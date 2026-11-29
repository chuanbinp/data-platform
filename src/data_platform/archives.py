"""Read selected files from downloaded ZIP archives."""

from io import BytesIO
from zipfile import BadZipFile, ZipFile
from zlib import error as DecompressionError


def read_zip_member(content: bytes, name: str) -> bytes:
    """Read one exact member in memory, rejecting missing or duplicate files."""
    with ZipFile(BytesIO(content)) as archive:
        matches = [entry for entry in archive.infolist() if entry.filename == name and not entry.is_dir()]
        if not matches:
            raise BadZipFile(f"Archive is missing {name}")
        if len(matches) != 1:
            raise BadZipFile(f"Duplicate archive member: {name}")
        try:
            return archive.read(matches[0])
        except (BadZipFile, DecompressionError) as exc:
            raise BadZipFile(f"Invalid archive member: {name}") from exc
