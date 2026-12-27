"""The mark that says that AI made a picture, a film or a sound. Programs can read it in the file, and nobody sees or hears it.

It is the `DigitalSourceType` of the IPTC, https://cv.iptc.org/newscodes/digitalsourcetype/, and a sentence beside it. No pixel and no sample is
another one for it.

  a JPEG   has it as XMP, in a part of its own (APP1) behind the first
  a WAV    has it as XMP, in a chunk of its own (`_PMX`) behind the sound
  a WebM   has it as two tags of the file. PyAV writes them when they are its `metadata` before the first picture is

`pack.py` puts it into the films and sounds of an avatar, and `bring.py` into what it makes of a film that has it. A face that somebody makes of a
picture or clip of their own gets none: how that was made is not known here, and to say something false is worse than to say nothing.
"""
import struct

SOURCE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"
SAYS = "Made by AI: an avatar of Midnight Avatars."
TAGS = {"DIGITAL_SOURCE_TYPE": SOURCE, "COMMENT": SAYS}
XMP = f"""<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""
 xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmlns:dc="http://purl.org/dc/elements/1.1/"
 Iptc4xmpExt:DigitalSourceType="{SOURCE}"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">{SAYS}</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="r"?>""".encode()
# What a JPEG has before its XMP, so that it is known for that.
XMP_IN_JPEG = b"http://ns.adobe.com/xap/1.0/\0"


def picture(jpeg):
    """A JPEG with the mark, and otherwise byte for byte the same."""
    if jpeg[:2] != b"\xff\xd8":
        raise ValueError("this is no JPEG")
    # The part that says it is a JPEG file (JFIF) has to stay the first.
    at = 4 + int.from_bytes(jpeg[4:6], "big") if jpeg[2:4] == b"\xff\xe0" else 2
    part = XMP_IN_JPEG + XMP
    return b"".join((jpeg[:at], b"\xff\xe1", struct.pack(">H", len(part) + 2), part, jpeg[at:]))


def sound(wav):
    """A WAV with the mark, and otherwise byte for byte the same, but for how large it says it is."""
    if wav[:4] != b"RIFF" or wav[8:12] != b"WAVE" or len(wav) % 2:
        raise ValueError("this is no WAV")
    # A chunk of an odd size is filled up, and does not count that.
    chunk = b"_PMX" + struct.pack("<I", len(XMP)) + XMP + b"\0" * (len(XMP) % 2)
    return b"".join((b"RIFF", struct.pack("<I", len(wav) + len(chunk) - 8), wav[8:], chunk))


def is_in(metadata):
    """Whether the mark is among the tags of a film."""
    return metadata.get("DIGITAL_SOURCE_TYPE") == SOURCE
