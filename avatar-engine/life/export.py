"""Turn Depth Anything V2 (small) into the one file that `make.py` needs, so that no other library has to be installed for it.

  export.py --model <folder of the downloaded model> --out ~/midnight-avatars/avatar-engine/life/depth.onnx

Needed once, and with a Python that has torch, transformers and onnx, which the one of the face service does not. It
reads the folder and nothing else, on the processor. See README.md for where the model is from.
"""
import argparse
import os

os.environ["CUDA_VISIBLE_DEVICES"] = ""
os.environ["HF_HUB_OFFLINE"] = "1"
import torch  # noqa: E402
from transformers import AutoModelForDepthEstimation  # noqa: E402

# The side of the picture it looks at, as in `head.py`.
LOOK = 518


class Net(torch.nn.Module):
    def __init__(self, folder):
        super().__init__()
        self.net = AutoModelForDepthEstimation.from_pretrained(folder, local_files_only=True, attn_implementation="eager")

    def forward(self, picture):
        return self.net(pixel_values=picture).predicted_depth


def main():
    asked = argparse.ArgumentParser()
    asked.add_argument("--model", required=True)
    asked.add_argument("--out", required=True)
    args = asked.parse_args()
    out = os.path.expanduser(args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    # Beside its place and then into it: half a file would be taken for the model.
    part = f"{out}.part"
    with torch.inference_mode():
        torch.onnx.export(Net(os.path.expanduser(args.model)).eval(), (torch.zeros(1, 3, LOOK, LOOK),), part,
                          input_names=["picture"], output_names=["depth"], opset_version=17, dynamo=False)
    os.replace(part, out)
    print(f"{out}, {os.path.getsize(out)} bytes")


if __name__ == "__main__":
    main()
