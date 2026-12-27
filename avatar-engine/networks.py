"""Ditto's networks, from its own repository and weights as install.sh leaves them in `home`.

Only the network definitions and a few formulas of its repository are used. Its pipeline is not:
that one draws whole films, holds a sentence back until 80 pictures of sound are there, and cannot
take back what it has begun.
"""
import os
import pickle
import sys

SAMPLE_RATE = 16000
# What the motion network draws at once, and how many numbers describe one picture of motion:
# size, three angles of the head, its place, and from EXPRESSION on the 21 x 3 points of the face.
WINDOW = 80
MOTION = 265
EXPRESSION = 202
# The face has so many points, each across, down and near.
POINTS = 21


def use(home):
    """Let Python find Ditto's code."""
    path = os.path.join(home, "vendor", "ditto")
    if path not in sys.path:
        sys.path.insert(0, path)


def weights(home, name):
    return os.path.join(home, "models", "ditto_pytorch", name)


def settings(home):
    """What Ditto calls its default arguments: the limits of its motion values, and the reference person."""
    # The one pickle here. install.sh takes no other file than the one whose SHA-256 was checked.
    with open(os.path.join(home, "models", "ditto_cfg", "v0.4_hubert_cfg_pytorch.pkl"), "rb") as file:
        return pickle.load(file)["default_kwargs"]


def network(home, name, file, **options):
    """One of Ditto's networks with its weights, on the processor."""
    use(home)
    import core.models.modules as modules
    return getattr(modules, name)(**options).load_model(weights(home, os.path.join("models", file)))


def motion_network(home):
    return network(home, "LMDM", "lmdm_v0.4_hubert.pth", motion_feat_dim=MOTION, audio_feat_dim=1103,
                   seq_frames=WINDOW, device="cpu")


def on_processor(path):
    """An ONNX network that runs on the processor, for what is only done now and then."""
    import onnxruntime
    onnxruntime.set_default_logger_severity(3)
    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = 4
    return onnxruntime.InferenceSession(path, options, providers=["CPUExecutionProvider"])


def on_card(path, limit_gb):
    """An ONNX network that runs on the graphics card, or an error: on the processor it would be too slow."""
    import onnxruntime
    onnxruntime.set_default_logger_severity(3)
    # The CUDA libraries are the ones PyTorch brought.
    onnxruntime.preload_dlls()
    session = onnxruntime.InferenceSession(path, providers=[("CUDAExecutionProvider", {
        "gpu_mem_limit": int(limit_gb * (1 << 30)), "arena_extend_strategy": "kSameAsRequested"})])
    if session.get_providers()[0] != "CUDAExecutionProvider":
        raise RuntimeError(f"{os.path.basename(path)} does not run on the graphics card")
    return session
