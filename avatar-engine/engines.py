"""The three heavy networks as TensorRT engines, made once for this graphics card.

  field    where each point of the face has moved to
  render   the moved face to a picture
  step     one sampling step of the motion network, with and without the sound at once

An engine only runs on the kind of card and with the TensorRT version it was made with, so the
folder is named after both. install.sh runs this file; the service never builds, it only loads.

Everything that needs PyTorch or TensorRT happens in a process of its own, one after the other: a process gives its memory back
only when it ends, and the Linux of a PC with 16 GB has 8.

On a laptop one engine can take a quarter of an hour. So each that is finished is kept when the rest is broken off, and the
next time it goes on with those that are missing.

Ditto also publishes these networks as ONNX files, but its `warp_network` needs a plugin that does
not fit this TensorRT. Here the network is cut at that place instead: the two samplings in the
volume stay in PyTorch (`drawing.py`), and everything around them goes into `field` and `render`.

TensorRT is imported as `tensorrt_bindings`, which is all of it. The package `tensorrt` only gives
that another name, and is not published ready to install.
"""
import argparse
import hashlib
import os
import re
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from card import hold_card  # noqa: E402
from networks import MOTION, WINDOW, motion_network, network  # noqa: E402

# Goes up when the engines are cut or built differently, which makes the old ones useless.
RECIPE = 1
# Pictures drawn at once.
BATCH = 5
# Half precision, where it was seen to change nothing. The motion network needs the full one.
HALF = {"field": True, "render": True, "step": False}
LOCK_WAIT_S = 20
# The exit code when the last line on stderr is a sentence for the user, as install.sh has it.
FOR_THE_USER = 3


class Unfit(RuntimeError):
    """The engines cannot be made here. The message is for the user."""


def folder(home):
    """Where the engines for this card and this TensorRT are, or belong."""
    import tensorrt_bindings as tensorrt
    import torch
    card = re.sub(r"[^a-z0-9]+", "-", torch.cuda.get_device_name(0).lower()).strip("-")
    return os.path.join(home, "engines", f"{card}-trt{tensorrt.__version__}-r{RECIPE}")


def path(home, name):
    return os.path.join(folder(home), f"{name}.engine")


def missing(home):
    return [name for name in HALF if not os.path.exists(path(home, name))]


class Engine:
    """An engine whose inputs and outputs are PyTorch tensors on the card. The next call overwrites the outputs."""

    def __init__(self, file):
        import tensorrt_bindings as tensorrt
        import torch
        self.logger = tensorrt.Logger(tensorrt.Logger.ERROR)
        with open(file, "rb") as source:
            self.engine = tensorrt.Runtime(self.logger).deserialize_cuda_engine(source.read())
        if self.engine is None:
            raise RuntimeError(f"{os.path.basename(file)} cannot be used on this card; install the face again")
        self.context = self.engine.create_execution_context()
        kinds = {tensorrt.DataType.FLOAT: torch.float32, tensorrt.DataType.HALF: torch.float16,
                 tensorrt.DataType.INT64: torch.int64}
        self.buffers, self.outputs = {}, []
        for at in range(self.engine.num_io_tensors):
            name = self.engine.get_tensor_name(at)
            self.buffers[name] = torch.empty(tuple(self.engine.get_tensor_shape(name)), device="cuda",
                                             dtype=kinds[self.engine.get_tensor_dtype(name)])
            self.context.set_tensor_address(name, self.buffers[name].data_ptr())
            if self.engine.get_tensor_mode(name) == tensorrt.TensorIOMode.OUTPUT:
                self.outputs.append(name)

    def __call__(self, **inputs):
        import torch
        for name, value in inputs.items():
            self.buffers[name].copy_(value)
        if not self.context.execute_async_v3(torch.cuda.current_stream().cuda_stream):
            raise RuntimeError("an engine failed on the graphics card")
        return [self.buffers[name] for name in self.outputs]


def export(home, work):
    """The three networks as ONNX files, from Ditto's PyTorch weights."""
    import torch
    from torch import nn
    warp = network(home, "WarpingNetwork", "warp_network.pth").eval()
    decoder = network(home, "SPADEDecoder", "decoder.pth").eval()
    motion = motion_network(home)

    class Field(nn.Module):
        """Heat maps and moved features to the weights of the 22 motions, and what is hidden behind what."""

        def __init__(self):
            super().__init__()
            self.dense = warp.dense_motion_network

        def forward(self, x):
            seen = self.dense.hourglass(x)
            count, _, _, height, width = seen.shape
            mask = torch.softmax(self.dense.mask(seen), 1)
            return mask, torch.sigmoid(self.dense.occlusion(seen.reshape(count, -1, height, width)))

    class Render(nn.Module):
        """The moved features to a picture."""

        def __init__(self):
            super().__init__()
            self.third, self.fourth, self.decoder = warp.third, warp.fourth, decoder

        def forward(self, volume, occlusion):
            return self.decoder(self.fourth(self.third(volume)) * occlusion)

    class Step(nn.Module):
        """What `guided_forward` of the motion network does, with the sound encoded beforehand."""

        def __init__(self):
            super().__init__()
            self.model, self.weight = motion.model, float(motion.guidance_weight)

        def forward(self, x, before, tokens, hidden, time):
            model = self.model
            moment = model.time_mlp(time)
            state = model.to_time_cond(moment) + hidden
            sound = model.norm_cond(torch.cat([tokens, model.to_time_tokens(moment).expand(2, -1, -1)], -2))
            start = model.input_projection(torch.cat([x, before], -1)).expand(2, -1, -1)
            out = model.final_layer(model.seqTransDecoder(start, sound, state))
            return out[:1] + (out[1:] - out[:1]) * self.weight

    def write(name, module, inputs, names, outputs):
        torch.onnx.export(module.eval(), inputs, os.path.join(work, f"{name}.onnx"), input_names=names,
                          output_names=outputs, opset_version=17, dynamo=False)

    with torch.no_grad():
        write("field", Field(), (torch.randn(BATCH, 110, 16, 64, 64),), ["x"], ["mask", "occlusion"])
        write("render", Render(), (torch.randn(BATCH, 512, 64, 64), torch.rand(BATCH, 1, 64, 64)),
              ["volume", "occlusion"], ["picture"])
        write("step", Step(), (torch.randn(1, WINDOW, MOTION), torch.randn(1, WINDOW, MOTION),
                               torch.randn(2, WINDOW, 512), torch.randn(2, 512), torch.full((1,), 500)),
              ["x", "before", "tokens", "hidden", "time"], ["start"])


def build(source, target, half):
    """An ONNX file to an engine for this card."""
    import tensorrt_bindings as tensorrt
    logger = tensorrt.Logger(tensorrt.Logger.ERROR)
    builder = tensorrt.Builder(logger)
    net = builder.create_network()
    parser = tensorrt.OnnxParser(net, logger)
    if not parser.parse_from_file(source):
        raise RuntimeError(f"{os.path.basename(source)}: {parser.get_error(0)}")
    config = builder.create_builder_config()
    config.builder_optimization_level = 5
    if half:
        config.set_flag(tensorrt.BuilderFlag.FP16)
    engine = builder.build_serialized_network(net, config)
    if engine is None:
        raise RuntimeError(f"TensorRT made no engine of {os.path.basename(source)}")
    with open(target, "wb") as file:
        file.write(engine)
        file.flush()
        os.fsync(file.fileno())


def fitting():
    """Refuse a card for which this PyTorch has no code, or with which it calculates wrongly."""
    import torch
    if not torch.cuda.is_available():
        raise Unfit("PyTorch cannot use the graphics card inside Linux. A newer driver from NVIDIA's website may help.")
    name, (major, minor) = torch.cuda.get_device_name(0), torch.cuda.get_device_capability(0)
    # Code for a card runs on every later one of its generation: that for sm_86 also on sm_89.
    built = [divmod(int(one[3:]), 10) for one in torch.cuda.get_arch_list() if one[3:].isdigit() and one.startswith("sm_")]
    if not any(its_major == major and its_minor <= minor for its_major, its_minor in built):
        raise Unfit(f"The {name} is of a generation that this version of the app cannot draw with (sm_{major}{minor}).")
    x = torch.randn(512, 512)
    if (x @ x - (x.cuda() @ x.cuda()).cpu()).abs().max() > 1e-2:
        raise Unfit(f"The {name} calculates something else than the processor, so nothing can be drawn with it.")


def where(home, *_):
    """Print the folder of the engines, once the card is known to be fit."""
    fitting()
    print(folder(home))


def load(_home, target):
    """Load each of them once, as the service does."""
    for name in HALF:
        Engine(os.path.join(target, f"{name}.engine"))


def build_one(_home, work, name):
    source = os.path.join(work, f"{name}.onnx")
    half = os.path.join(work, f"{name}.half")
    build(source, half, HALF[name])
    # It has its name only when it is whole, because that is what the next time goes by.
    os.replace(half, os.path.join(work, "engines", f"{name}.engine"))
    os.remove(source)


# What runs in a process of its own.
PARTS = {"where": where, "export": export, "build": build_one, "load": load}


def alone(args, part, *words):
    """Run one of PARTS in a process of its own. Returns how it ended, and the last line it printed."""
    command = [sys.executable, "-I", "-B", os.path.abspath(__file__), "--root", args.root, "--part", part, *words]
    done = subprocess.run(command, stdout=subprocess.PIPE, text=True)
    return done.returncode, (done.stdout.splitlines() or [""])[-1]


def needed(args, part, *words):
    """The same, and end like it when it has failed: it has said why."""
    code, said = alone(args, part, *words)
    if code != 0:
        sys.exit(FOR_THE_USER if code == FOR_THE_USER else 1)
    return said


def workshop(home, target):
    """Where the engines for one card are built: another folder as soon as the networks, or how they are built, are others."""
    made_of = hashlib.sha256()
    for name in ("engines.py", "networks.py", "files.json"):
        with open(os.path.join(HERE, name), "rb") as file:
            made_of.update(hashlib.sha256(file.read()).digest())
    return os.path.join(home, f"building-{os.path.basename(target)}-{made_of.hexdigest()[:12]}")


def clear(home, but=""):
    """Remove what was left when a build was broken off, except for one folder."""
    for name in os.listdir(home):
        if name.startswith("building-") and name != os.path.basename(but):
            shutil.rmtree(os.path.join(home, name), ignore_errors=True)


def make(args, home, target):
    """Build all that are missing, and give them their place once each has been loaded."""
    began = time.monotonic()
    os.makedirs(os.path.join(home, "engines"), exist_ok=True)
    work = workshop(home, target)
    clear(home, work)
    done, exported = os.path.join(work, "engines"), os.path.join(work, "exported")
    os.makedirs(done, exist_ok=True)
    left = [name for name in HALF if not os.path.exists(os.path.join(done, f"{name}.engine"))]
    print("exporting the networks", flush=True)
    if left and not os.path.exists(exported):
        needed(args, "export", work)
        os.sync()
        open(exported, "w").close()
    for name in HALF:
        if name in left:
            try:
                needed(args, "build", work, name)
            except SystemExit:
                # The next time from the networks on, in case it was the file. What is finished stays.
                os.remove(exported)
                raise
        print(f"built {name}, {time.monotonic() - began:.0f} s" if name in left else f"{name} was built before", flush=True)
    # Loaded once before the old ones go.
    try:
        needed(args, "load", done)
    except SystemExit:
        shutil.rmtree(work, ignore_errors=True)
        raise
    shutil.rmtree(target, ignore_errors=True)
    os.replace(done, target)
    clear(home)
    for other in os.listdir(os.path.join(home, "engines")):
        if other != os.path.basename(target):
            shutil.rmtree(os.path.join(home, "engines", other))
            print(f"removed the engines of {other}")
    print(f"engines built in {time.monotonic() - began:.0f} s: {target}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, help="where install.sh put the service")
    parser.add_argument("--again", action="store_true", help="build them also when they are there")
    parser.add_argument("--part", nargs="+", help=argparse.SUPPRESS)
    args = parser.parse_args()
    home = os.path.join(args.root, "ditto")
    if args.part:
        name, *words = args.part
        PARTS[name](home, *words)
        return
    try:
        lock = hold_card(args.root, LOCK_WAIT_S, "The graphics card is in use by an avatar. Hide the face first.")
    except RuntimeError as busy:
        raise Unfit(str(busy)) from None
    target = needed(args, "where")
    is_there = all(os.path.exists(os.path.join(target, f"{name}.engine")) for name in HALF)
    # Also anew when they do not load: a driver can have changed that.
    if is_there and not args.again and alone(args, "load", target)[0] == 0:
        clear(home)
        print(f"engines are there: {target}")
    else:
        make(args, home, target)
    lock.close()


if __name__ == "__main__":
    try:
        main()
    except Unfit as unfit:
        print(unfit, file=sys.stderr)
        sys.exit(FOR_THE_USER)
