"""
RKT Helper

Sits in the Windows tray and lets the eVisionCare extension read the newest
RKT (Nidek ARK-1) files in C:/DATA/RKT/TXT: the individual AR / KM runs and
pupil sizes that eVisionCare's own XML import leaves out. No window.

It does nothing until the extension asks (on the exam screen); files are only
read then, and kept in memory until they change, so it stays light.

Run:     pythonw rkt_helper.py            (tray icon)
Options: --folder "D:/somewhere/else"  --dump (print and exit)  --serve (no tray, console)
Build:   see README.md (auto-py-to-exe, one file, window based)
Needs:   Python 3, plus pystray and Pillow for the tray icon (pip install pystray pillow)
"""

import argparse
import codecs
import datetime as dt
import os
import re
import sys
import threading
import xml.etree.ElementTree as ET

APP_NAME = "RKT Helper"
# Shown in the tray menu and sent to the extension (its popup warns about an older helper).
# 2: AR / KM runs laid out as a grid, one run per line. 3: tray only, no window.
VERSION = 3
DEFAULT_FOLDER = r"C:/DATA/RKT/TXT"
DEFAULT_COUNT = 5


# ---------------------------------------------------------------------------
# Reading the folder and the XML (no Windows or GUI needed: testable anywhere)
# ---------------------------------------------------------------------------

def latest_files(folder, count=DEFAULT_COUNT):
    """The newest `count` files in `folder` (newest first), by modified time."""
    try:
        entries = [e for e in os.scandir(folder) if e.is_file()]
    except FileNotFoundError:
        raise FileNotFoundError(f"Folder not found: {folder}")
    entries.sort(key=lambda e: e.stat().st_mtime, reverse=True)
    return [e.path for e in entries[:count]]


_DECL_ENCODING = re.compile(rb'^\s*<\?xml[^>]*encoding\s*=\s*["\']([A-Za-z0-9._-]+)["\']')


def read_xml_text(path):
    """
    The file as text. UTF-16 and UTF-8 are recognised from the start of the
    file (the Nidek ARK-1 writes UTF-16). Otherwise uses the encoding named in
    the XML declaration (e.g. Shift_JIS, which Python's XML parser can't read
    by itself), else UTF-8, else Windows-1252.
    """
    with open(path, "rb") as f:
        raw = f.read()
    # UTF-16 (what the Nidek ARK-1 writes) or UTF-8 with a byte-order mark.
    for bom, enc in ((codecs.BOM_UTF8, "utf-8-sig"), (codecs.BOM_UTF16_LE, "utf-16"), (codecs.BOM_UTF16_BE, "utf-16")):
        if raw.startswith(bom):
            return raw.decode(enc)
    # UTF-16 without a byte-order mark: every other byte of "<?xml" is zero.
    if raw[:2] == b"<\x00":
        return raw.decode("utf-16-le")
    if raw[:2] == b"\x00<":
        return raw.decode("utf-16-be")
    m = _DECL_ENCODING.match(raw)
    tried = [m.group(1).decode("ascii")] if m else []
    tried += ["utf-8-sig", "cp1252"]
    for enc in tried:
        try:
            return raw.decode(enc)
        except (LookupError, UnicodeDecodeError):
            continue
    return raw.decode("utf-8", errors="replace")


def parse_file(path):
    """
    One file, read and parsed:
      { path, name, modified (datetime), size, root (Element or None), error (str or None) }
    """
    st = os.stat(path)
    info = {
        "path": path,
        "name": os.path.basename(path),
        "modified": dt.datetime.fromtimestamp(st.st_mtime),
        "size": st.st_size,
        "root": None,
        "error": None,
    }
    try:
        text = read_xml_text(path)
        # The text is already decoded, so drop the declaration's encoding.
        text = re.sub(r'^\s*<\?xml[^>]*\?>', "", text, count=1)
        info["root"] = ET.fromstring(text)
    except ET.ParseError as e:
        info["error"] = f"Not valid XML: {e}"
    except OSError as e:
        info["error"] = f"Couldn't read the file: {e}"
    return info


def local(tag):
    """Tag without its namespace: '{urn:x}Name' -> 'Name'."""
    return tag.split("}", 1)[1] if tag.startswith("{") else tag


def flatten(root):
    """
    Every element with text or attributes, as (path, value) pairs, e.g.
    ('Data/R/AR/ARList[2]/Sphere', '+1.25') or ('Data/R/Sphere@unit', 'D').
    """
    out = []

    def walk(el, path):
        name = local(el.tag)
        attrs = dict(el.attrib)
        if "No" in attrs:  # repeated readings: ARList No="2" -> ARList[2]
            name += f"[{attrs.pop('No').strip()}]"
        here = f"{path}/{name}" if path else name
        for k, v in attrs.items():
            out.append((f"{here}@{local(k)}", v))
        text = (el.text or "").strip()
        if text:
            out.append((here, text))
        for child in el:
            walk(child, here)

    walk(root, "")
    return out


def as_text(info):
    """A plain-text dump of one file (for the Copy button and testing)."""
    lines = [f"{info['name']}  ({info['modified']:%Y-%m-%d %H:%M:%S}, {info['size']} bytes)"]
    if info["error"]:
        lines.append(f"  ERROR: {info['error']}")
    else:
        lines += [f"  {p} = {v}" for p, v in flatten(info["root"])]
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# What eVisionCare's own XML import leaves out, as text for its note boxes
# ---------------------------------------------------------------------------
EYES = (("R", "OD"), ("L", "OS"))


def _txt(el, path):
    found = el.find(path) if el is not None else None
    return (found.text or "").strip() if found is not None else ""


def _axis(a):
    """'21' -> '021' (axes are written with 3 digits); '' stays ''."""
    return a.zfill(3) if a.isdigit() else a


def _runs(eye_el, list_path):
    """The numbered runs (ARList / KMList), in order of their No."""
    runs = eye_el.findall(list_path) if eye_el is not None else []
    return sorted(runs, key=lambda r: int(r.get("No", "0").strip() or 0))


def _dpt(v):
    """'1.5' -> '+1.50', '-2.25' -> '-2.25' (same width for the grid); other text as is."""
    try:
        return f"{float(v):+.2f}"
    except (TypeError, ValueError):
        return v or ""


def ar_run_text(run):
    """'+1.25  -2.25  x021  CI9'"""
    sph, cyl, axis, ci = (_txt(run, k) for k in ("Sphere", "Cylinder", "Axis", "ConfidenceIndex"))
    parts = [_dpt(sph), _dpt(cyl), f"x{_axis(axis)}" if axis else "", f"CI{ci}" if ci else ""]
    return "  ".join(p for p in parts if p)


def km_run_text(run):
    """'K1 42.00@018 (8.03)  K2 44.25@108 (7.61)'"""
    out = []
    for k in ("R1", "R2"):
        power, axis, radius = _txt(run, f"{k}/Power"), _txt(run, f"{k}/Axis"), _txt(run, f"{k}/Radius")
        if power or radius:
            out.append(f"K{k[1]} {power}@{_axis(axis)}" + (f" ({radius})" if radius else ""))
    return "  ".join(out)


def rkt_extras(root):
    """
    From one RKT file: the individual AR and KM runs (for the note box next to
    keratometry) and the pupil sizes (for the note box next to PD). Trial lens,
    contact lens and AR peripheral values are left out on purpose.
    The runs are laid out as a grid, one run per line:
        AR OD #1  +1.25  -2.25  x021  CI9
        AR OD #2  ...
        (blank line)
        KM OD #1  K1 42.00@018 (8.03)  K2 44.25@108 (7.61)
      { "date", "time", "patientNo", "kmNote", "pdNote" }
    """
    groups = []
    for label, list_path, fmt in (("AR", "AR/ARList", ar_run_text), ("KM", "KM/KMList", km_run_text)):
        lines = []
        for xml_eye, eye in EYES:
            runs = [fmt(r) for r in _runs(root.find(xml_eye), list_path)]
            lines += [f"{label} {eye} #{i}  {t}" for i, t in enumerate(runs, 1) if t]
        if lines:
            groups.append("\n".join(lines))
    lines = ["\n\n".join(groups)] if groups else []
    pupils = []
    for xml_eye, eye in EYES:
        size = _txt(root.find(xml_eye), "PS/PSList/Size")
        if size:
            pupils.append(f"{eye} {size} mm")
    return {
        "date": _txt(root, "Date"),
        "time": _txt(root, "Time"),
        "patientNo": _txt(root, "Patient/No."),
        "kmNote": "\n".join(lines),
        "pdNote": f"Pupil size: {', '.join(pupils)}" if pupils else "",
    }


# ---------------------------------------------------------------------------
# Local server for the browser extension (this computer only)
# ---------------------------------------------------------------------------
SERVER_PORT = 47321  # the extension asks http://127.0.0.1:47321/rkt/latest


def _num(v):
    """'+1.25' -> 1.25, '021' -> 21.0, '' -> None (numbers compare the same however they're written)."""
    try:
        return float(str(v).replace("mm", "").replace("D", "").strip())
    except ValueError:
        return None


def match_values(root):
    """
    The values eVisionCare's own XML import puts in its boxes (the medians and
    PD), so the extension can tell which of the recent files was imported for
    the patient on screen: compare these to what eVisionCare shows.
    """
    out = {}
    for xml_eye, eye in EYES:
        e = root.find(xml_eye)
        out[eye] = {
            "arSphere": _num(_txt(e, "AR/ARMedian/Sphere")),
            "arCylinder": _num(_txt(e, "AR/ARMedian/Cylinder")),
            "arAxis": _num(_txt(e, "AR/ARMedian/Axis")),
            "k1Power": _num(_txt(e, "KM/KMMedian/R1/Power")),
            "k1Axis": _num(_txt(e, "KM/KMMedian/R1/Axis")),
            "k1Radius": _num(_txt(e, "KM/KMMedian/R1/Radius")),
            "k2Power": _num(_txt(e, "KM/KMMedian/R2/Power")),
            "k2Axis": _num(_txt(e, "KM/KMMedian/R2/Axis")),
            "k2Radius": _num(_txt(e, "KM/KMMedian/R2/Radius")),
        }
    out["farPD"] = _num(_txt(root, "PD/PDList/FarPD"))
    out["nearPD"] = _num(_txt(root, "PD/PDList/NearPD"))
    return out


_cache = {}  # path -> ((mtime, size), extras): a file is only read again when it changes
_cache_lock = threading.Lock()


def file_extras(path):
    """One file's extras and values to match on (None if it can't be read), from memory if unchanged."""
    st = os.stat(path)
    key = (st.st_mtime, st.st_size)
    with _cache_lock:
        hit = _cache.get(path)
        if hit and hit[0] == key:
            return hit[1]
    info = parse_file(path)
    out = None if info["error"] else {"file": info["name"], "modified": info["modified"].isoformat(timespec="seconds"),
                                      **rkt_extras(info["root"]), "match": match_values(info["root"])}
    with _cache_lock:
        _cache[path] = (key, out)
        for old in [k for k in _cache if not os.path.exists(k)]:  # files moved / deleted
            del _cache[old]
    return out


def recent_extras(folder, count=DEFAULT_COUNT):
    """The newest `count` readable files, newest first, each with its notes and the values to match on."""
    return [x for x in (file_extras(p) for p in latest_files(folder, count)) if x]


def latest_extras(folder):
    """The newest file in the folder that can be read, with its extras (or None)."""
    for path in latest_files(folder, DEFAULT_COUNT):
        x = file_extras(path)
        if x:
            return {k: v for k, v in x.items() if k != "match"}
    return None


STATUS = {"asked": None}  # when the extension last asked (shown in the tray menu)


def start_server(folder, port=SERVER_PORT):
    """
    GET /rkt/recent -> JSON for the newest 5 RKT files (notes + values to match
    on); the extension picks the one matching what eVisionCare imported.
    GET /rkt/latest -> just the newest one. Listens on 127.0.0.1
    only, so nothing outside this computer can reach it. It sends no CORS
    header, so ordinary web pages can't read it (the extension can).
    """
    import json
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            route = self.path.split("?")[0]
            if route not in ("/rkt/latest", "/rkt/recent"):
                self.send_error(404)
                return
            STATUS["asked"] = dt.datetime.now()
            try:
                data = latest_extras(folder) if route == "/rkt/latest" else recent_extras(folder)
                body, code = json.dumps({"ok": bool(data), "data": data, "version": VERSION}).encode("utf-8"), 200
            except Exception as e:  # folder missing etc.
                body, code = json.dumps({"ok": False, "error": str(e), "version": VERSION}).encode("utf-8"), 200
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):  # quiet (a windowed exe has no console)
            pass

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


# ---------------------------------------------------------------------------
# Tray icon (Windows)
# ---------------------------------------------------------------------------

RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"


def message(text, error=False):
    """A message box (the exe has no console)."""
    if os.name == "nt":
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, str(text), APP_NAME, 0x10 if error else 0x40)
    else:
        print(text, file=sys.stderr if error else sys.stdout)


def ask_yes_no(text):
    """Yes / No message box. Off Windows (testing) the answer is always No."""
    if os.name != "nt":
        print(text, file=sys.stderr)
        return False
    import ctypes
    return ctypes.windll.user32.MessageBoxW(None, str(text), APP_NAME, 0x04 | 0x20) == 6  # MB_YESNO | question; 6 = Yes


def load_tray():
    """(pystray, None), or (None, the error) when pystray or Pillow can't be loaded."""
    try:
        import pystray  # noqa: F401  (pystray also loads Pillow)
        from PIL import Image, ImageDraw  # noqa: F401
        return pystray, None
    except Exception as e:  # ModuleNotFoundError, or a broken / mismatched install
        return None, e


def console_python():
    """python.exe next to the running pythonw.exe (pip needs the console one)."""
    exe = sys.executable
    if os.path.basename(exe).lower() == "pythonw.exe":
        py = os.path.join(os.path.dirname(exe), "python.exe")
        if os.path.exists(py):
            return py
    return exe


def pip_install_tray():
    """Installs pystray and Pillow into THIS Python. Returns (ok, last lines of pip's output)."""
    import subprocess
    try:
        r = subprocess.run([console_python(), "-m", "pip", "install", "--upgrade", "pystray", "pillow"],
                           capture_output=True, text=True, timeout=600,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        out = (r.stdout + r.stderr).strip()
        ok = r.returncode == 0
    except Exception as e:  # no pip, no network, timeout...
        ok, out = False, str(e)
    if ok:  # pip may have made the per-user folder just now: let this run see it
        import importlib
        import site
        user_site = site.getusersitepackages()
        if os.path.isdir(user_site) and user_site not in sys.path:
            site.addsitedir(user_site)
        importlib.invalidate_caches()
    return ok, "\n".join(out.splitlines()[-8:])


def tray_or_explain():
    """pystray, or None after telling the user why there's no tray icon (and offering to fix it)."""
    pystray, err = load_tray()
    if pystray:
        return pystray
    fix = f'"{console_python()}" -m pip install pystray pillow'
    if getattr(sys, "frozen", False):
        message(f"{APP_NAME} can't show its tray icon: this .exe was built without pystray / Pillow.\n({err})\n\n"
                f"It keeps running in the background and the extension still works.\n\n"
                f"To fix: in the Python that runs auto-py-to-exe, run  pip install pystray pillow,  "
                f"add the hidden import pystray._win32, and build the .exe again.", error=True)
        return None
    if ask_yes_no(f"{APP_NAME} can't load its tray icon library:\n{type(err).__name__}: {err}\n\n"
                  f"It's running with this Python:\n{sys.executable}\n"
                  f"(pystray has to be installed into this one; it may be in another Python on this computer.)\n\n"
                  f"Install pystray and Pillow into it now? (needs internet, takes a minute)"):
        ok, out = pip_install_tray()
        if ok:
            pystray, err = load_tray()
            if pystray:
                return pystray
            out = f"Installed, but it still won't load: {type(err).__name__}: {err}"
        message(f"Couldn't set up the tray icon.\n\n{out}\n\nYou can try it yourself in a Command Prompt:\n{fix}", error=True)
    message(f"{APP_NAME} is running WITHOUT a tray icon. The extension still works.\n\n"
            f"To get the icon back, run this in a Command Prompt, then restart the helper:\n{fix}\n\n"
            f"(To stop this one: Task Manager > {os.path.basename(sys.executable)}.)", error=True)
    return None


def start_command(folder):
    """The command Windows runs at sign-in: this exe (or pythonw + this script), with the folder if not the default."""
    if getattr(sys, "frozen", False):
        cmd = f'"{sys.executable}"'
    else:
        pyw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
        cmd = f'"{pyw if os.path.exists(pyw) else sys.executable}" "{os.path.abspath(__file__)}"'
    return cmd + (f' --folder "{folder}"' if os.path.normcase(folder) != os.path.normcase(DEFAULT_FOLDER) else "")


def starts_with_windows():
    if os.name != "nt":
        return False
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as k:
            winreg.QueryValueEx(k, APP_NAME)
            return True
    except OSError:
        return False


def set_start_with_windows(on, folder):
    import winreg
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as k:
        if on:
            winreg.SetValueEx(k, APP_NAME, 0, winreg.REG_SZ, start_command(folder))
        else:
            try:
                winreg.DeleteValue(k, APP_NAME)
            except FileNotFoundError:
                pass


def tray_image():
    """A small eye on a blue square, drawn here (no icon file to ship)."""
    from PIL import Image, ImageDraw
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((2, 2, 62, 62), radius=12, fill=(51, 135, 197, 255))
    d.ellipse((8, 18, 56, 46), fill=(255, 255, 255, 255))
    d.ellipse((22, 20, 42, 44), fill=(34, 36, 74, 255))
    d.ellipse((28, 26, 34, 32), fill=(255, 255, 255, 255))
    return img


def run_tray(folder, pystray):

    def folder_line(_item):
        try:
            n = len(latest_files(folder, DEFAULT_COUNT))
            return f"Folder: {folder} ({n} newest files)"
        except FileNotFoundError:
            return f"Folder not found: {folder}"

    def asked_line(_item):
        t = STATUS["asked"]
        return f"Extension last asked: {t:%H:%M:%S}" if t else "Extension hasn't asked yet"

    def open_folder(_icon, _item):
        if os.path.isdir(folder):
            os.startfile(folder)
        else:
            message(f"Folder not found: {folder}", error=True)

    def toggle_start(_icon, _item):
        try:
            set_start_with_windows(not starts_with_windows(), folder)
        except OSError as e:
            message(f"Couldn't change Start with Windows: {e}", error=True)

    def quit_(icon, _item):
        icon.stop()

    menu = pystray.Menu(
        pystray.MenuItem(f"{APP_NAME} v{VERSION} - running", None, enabled=False),
        pystray.MenuItem(folder_line, None, enabled=False),
        pystray.MenuItem(asked_line, None, enabled=False),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Open folder", open_folder),
        pystray.MenuItem("Start with Windows", toggle_start, checked=lambda _i: starts_with_windows()),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Quit", quit_),
    )
    pystray.Icon("rkt-helper", tray_image(), f"{APP_NAME} v{VERSION}", menu).run()


def main():
    p = argparse.ArgumentParser(description=APP_NAME)
    p.add_argument("--folder", default=DEFAULT_FOLDER, help=f"folder to read (default {DEFAULT_FOLDER})")
    p.add_argument("--count", type=int, default=DEFAULT_COUNT, help="how many of the newest files to print with --dump")
    p.add_argument("--dump", action="store_true", help="print the newest files as text and exit")
    p.add_argument("--serve", action="store_true", help="no tray icon: serve the extension from the console (for testing)")
    args = p.parse_args()

    if args.dump:
        for path in latest_files(args.folder, args.count):
            info = parse_file(path)
            print(as_text(info))
            if not info["error"]:
                e = rkt_extras(info["root"])
                print(f"  --- for eVisionCare (Keratometry note) ---\n{e['kmNote']}\n  --- (PD note) ---\n{e['pdNote']}")
            print()
        return

    try:
        start_server(args.folder)
    except OSError:  # the port is taken: almost always a copy that's already running
        message(f"{APP_NAME} is already running (look for its icon in the tray, near the clock).")
        return

    if args.serve:
        print(f"Serving {args.folder} on http://127.0.0.1:{SERVER_PORT}/rkt/recent (Ctrl+C to stop)")
        threading.Event().wait()
        return
    pystray = tray_or_explain()
    if pystray is None:
        threading.Event().wait()  # keep answering the extension without an icon
        return
    run_tray(args.folder, pystray)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # a windowed exe has no console: show the error instead of vanishing
        message(e, error=True)
        sys.exit(1)
