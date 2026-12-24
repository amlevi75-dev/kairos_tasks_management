"""
Project folders on disk or on a file share.

    <storage root>/0042 Spring launch/00 General/
                                     /01 Brief/ ...

The folder is the source of truth for what files exist, so a file someone
copies in from Windows Explorer shows up in Kairos too. The project_files
table only adds who uploaded what.

Folder names are fixed when the project or stage is created. Renaming a stage
later does not rename its folder, so shortcuts people made keep working.
"""
import os
import re
import uuid
from pathlib import Path

GENERAL = "00 General"
CHUNK = 1024 * 1024

_ILLEGAL = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
_HIDDEN = {"thumbs.db", "desktop.ini", ".ds_store"}


class StorageError(Exception):
    """The storage location can't be reached or written to."""


class TooLarge(Exception):
    pass


def safe_name(name: str, limit: int = 120) -> str:
    """A name Windows and Linux both accept, with no path parts in it."""
    name = _ILLEGAL.sub(" ", name or "")
    name = re.sub(r"\s+", " ", name).strip(" .")
    stem, ext = os.path.splitext(name)
    if len(name) > limit:
        ext = ext[:16]
        stem = stem[: limit - len(ext)].rstrip(" .")
        name = stem + ext
    if stem.split(".")[0].upper() in _RESERVED:
        name = "_" + name
    return name or "file"


def project_folder_name(project_id: int, name: str) -> str:
    return f"{project_id:04d} {safe_name(name, 80)}"


def stage_folder_name(number: int, name: str, taken: set[str]) -> str:
    base = f"{number:02d} {safe_name(name, 60)}"
    out, n = base, 2
    while out.lower() in taken:
        out, n = f"{base} ({n})", n + 1
    return out


def ensure_folders(root: str, project_folder: str, folders: list[str]) -> None:
    try:
        # Never create the root itself: if a share is disconnected, that would
        # quietly start a second copy on the server's own disk.
        if not Path(root).is_dir():
            raise StorageError("storage root not found")
        for f in folders:
            (Path(root) / project_folder / f).mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise StorageError(str(e)) from e


def _visible(name: str) -> bool:
    return not (name.lower() in _HIDDEN or name.startswith((".", "~$")))


def list_folders(root: str, project_folder: str) -> dict[str, list[dict]]:
    """{folder: [{name, size, modified}]} for one level of subfolders. A
    project whose folder was never created is simply empty."""
    base = Path(root) / project_folder
    out: dict[str, list[dict]] = {}
    try:
        if not Path(root).is_dir():
            raise StorageError("storage root not found")
        if not base.is_dir():
            return out
        for d in sorted(base.iterdir(), key=lambda p: p.name.lower()):
            if not d.is_dir() or d.is_symlink() or not _visible(d.name):
                continue
            files = []
            with os.scandir(d) as it:
                for e in it:
                    if e.is_file(follow_symlinks=False) and _visible(e.name):
                        st = e.stat()
                        files.append({"name": e.name, "size": st.st_size, "modified": st.st_mtime})
            out[d.name] = sorted(files, key=lambda f: f["name"].lower())
    except OSError as e:
        raise StorageError(str(e)) from e
    return out


def file_path(root: str, project_folder: str, folder: str, name: str) -> Path | None:
    """The path of an existing file, or None. `folder` and `name` come from the
    client, so each must be a single plain path component."""
    for part in (folder, name):
        if not part or part in (".", "..") or _ILLEGAL.search(part):
            return None
    p = Path(root) / project_folder / folder / name
    try:
        return p if p.is_file() and not p.is_symlink() and not p.parent.is_symlink() else None
    except OSError as e:
        raise StorageError(str(e)) from e


def save(root: str, project_folder: str, folder: str, filename: str, src, max_bytes: int) -> tuple[str, int]:
    """Write an upload and return (name used, size). Never overwrites: a second
    "plan.pdf" becomes "plan (2).pdf". Data goes to a temporary file first, so
    nobody sees a half-written one."""
    name = safe_name(os.path.basename((filename or "").replace("\\", "/")))
    ensure_folders(root, project_folder, [folder])
    target = Path(root) / project_folder / folder
    tmp = target / f".{uuid.uuid4().hex}.uploading"
    size = 0
    try:
        with open(tmp, "xb") as out:
            while chunk := src.read(CHUNK):
                size += len(chunk)
                if size > max_bytes:
                    raise TooLarge()
                out.write(chunk)
        stem, ext = os.path.splitext(name)
        n = 1
        while True:
            candidate = name if n == 1 else f"{stem} ({n}){ext}"
            try:
                # "x" claims the name, so two people uploading the same file
                # at the same moment can't take each other's.
                open(target / candidate, "xb").close()
                break
            except FileExistsError:
                n += 1
        os.replace(tmp, target / candidate)
        return candidate, size
    except OSError as e:
        raise StorageError(str(e)) from e
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
