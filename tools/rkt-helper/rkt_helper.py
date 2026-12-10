"""
RKT Helper (test version)

A small window that keeps an eye on the RKT export folder (C:/DATA/RKT/TXT).
It reads the newest 5 files there (they're XML) and shows what's inside each
one. What to pull out of the XML will be added next; for now it shows the
whole XML tree so we can see the layout. (The tray icon comes back at the end.)

The folder is checked every few seconds; a new file shows up at the top of
the list by itself.

Run:     python rkt_helper.py
Options: python rkt_helper.py --folder "D:/somewhere/else" --count 5
Build:   see README.md (auto-py-to-exe, one file, window based)
Needs:   Python 3 only (no extra packages)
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
# Shown in the window title and sent to the extension (its popup warns about an older helper).
# 2: AR / KM runs laid out as a grid, one run per line.
VERSION = 2
DEFAULT_FOLDER = r"C:/DATA/RKT/TXT"
DEFAULT_COUNT = 5
CHECK_EVERY_MS = 3000  # how often the folder is checked for new files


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


def recent_extras(folder, count=DEFAULT_COUNT):
    """The newest `count` readable files, newest first, each with its notes and the values to match on."""
    out = []
    for path in latest_files(folder, count):
        info = parse_file(path)
        if not info["error"]:
            out.append({"file": info["name"], "modified": info["modified"].isoformat(timespec="seconds"),
                        **rkt_extras(info["root"]), "match": match_values(info["root"])})
    return out


def latest_extras(folder):
    """The newest file in the folder that can be read, with its extras (or None)."""
    for path in latest_files(folder, DEFAULT_COUNT):
        info = parse_file(path)
        if not info["error"]:
            return {"file": info["name"], "modified": info["modified"].isoformat(timespec="seconds"), **rkt_extras(info["root"])}
    return None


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
# Window (tkinter)
# ---------------------------------------------------------------------------

class App:
    def __init__(self, folder, count):
        import tkinter as tk
        from tkinter import ttk

        self.tk, self.ttk = tk, ttk
        self.folder = folder
        self.count = count
        self.files = []          # parsed infos, newest first
        self.seen_newest = None  # (path, mtime) of the newest file last time we looked

        self.root = tk.Tk()
        self.root.title(f"{APP_NAME} v{VERSION} - {folder}")
        self.root.geometry("980x560")
        self.build_window()

    # ---- window -----------------------------------------------------------
    def build_window(self):
        tk, ttk = self.tk, self.ttk
        top = ttk.Frame(self.root, padding=6)
        top.pack(fill="x")
        ttk.Button(top, text="Refresh", command=self.refresh).pack(side="left")
        ttk.Button(top, text="Open folder", command=self.open_folder).pack(side="left", padx=4)
        ttk.Button(top, text="Copy as text", command=self.copy_selected).pack(side="left")
        self.status = ttk.Label(top, text="")
        self.status.pack(side="left", padx=10)

        body = ttk.PanedWindow(self.root, orient="horizontal")
        body.pack(fill="both", expand=True, padx=6, pady=(0, 6))

        left = ttk.Frame(body)
        ttk.Label(left, text=f"Latest {self.count} files").pack(anchor="w")
        self.file_list = tk.Listbox(left, width=42, exportselection=False)
        self.file_list.pack(fill="both", expand=True)
        self.file_list.bind("<<ListboxSelect>>", lambda e: self.show_selected())
        body.add(left, weight=1)

        right = ttk.Frame(body)
        # What the extension will add in eVisionCare (the parts its own import leaves out).
        ttk.Label(right, text="For eVisionCare: note next to Keratometry, then note next to PD").pack(anchor="w")
        self.preview = tk.Text(right, height=7, wrap="word", font=("Consolas", 9))
        self.preview.pack(fill="x", pady=(0, 6))
        self.tree = ttk.Treeview(right, columns=("value",), show="tree headings")
        self.tree.heading("#0", text="Element")
        self.tree.heading("value", text="Value")
        self.tree.column("#0", width=320)
        self.tree.column("value", width=420)
        scroll = ttk.Scrollbar(right, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=scroll.set)
        self.tree.pack(side="left", fill="both", expand=True)
        scroll.pack(side="right", fill="y")
        body.add(right, weight=3)

    def refresh(self):
        try:
            paths = latest_files(self.folder, self.count)
            self.files = [parse_file(p) for p in paths]
            bad = sum(1 for f in self.files if f["error"])
            self.status.config(text=f"{len(self.files)} file(s) read at {dt.datetime.now():%H:%M:%S}"
                                    + (f" - {bad} couldn't be read" if bad else ""))
        except Exception as e:  # folder missing, no permission, ...
            self.files = []
            self.status.config(text=str(e))
        self.file_list.delete(0, "end")
        for f in self.files:
            mark = "  (!)" if f["error"] else ""
            self.file_list.insert("end", f"{f['modified']:%m-%d %H:%M:%S}  {f['name']}{mark}")
        if self.files:
            self.file_list.selection_set(0)
        self.show_selected()

    def selected(self):
        sel = self.file_list.curselection()
        return self.files[sel[0]] if sel and sel[0] < len(self.files) else None

    def show_selected(self):
        self.tree.delete(*self.tree.get_children())
        self.preview.delete("1.0", "end")
        info = self.selected()
        if not info:
            return
        if not info["error"]:
            e = rkt_extras(info["root"])
            self.preview.insert("1.0", f"{e['kmNote']}\n\n{e['pdNote']}")
        if info["error"]:
            self.tree.insert("", "end", text="Error", values=(info["error"],))
            return

        def add(parent, el):
            text = (el.text or "").strip()
            node = self.tree.insert(parent, "end", text=local(el.tag), values=(text,), open=True)
            for k, v in el.attrib.items():
                self.tree.insert(node, "end", text=f"@{local(k)}", values=(v,))
            for child in el:
                add(node, child)

        add("", info["root"])

    def copy_selected(self):
        info = self.selected()
        if info:
            self.root.clipboard_clear()
            self.root.clipboard_append(as_text(info))
            self.status.config(text=f"Copied {info['name']}")

    def open_folder(self):
        if os.path.isdir(self.folder):
            if hasattr(os, "startfile"):  # Windows
                os.startfile(self.folder)
        else:
            self.status.config(text=f"Folder not found: {self.folder}")

    # ---- watching for new files ------------------------------------------
    def check_folder(self):
        try:
            paths = latest_files(self.folder, 1)
            newest = (paths[0], os.stat(paths[0]).st_mtime) if paths else None
        except Exception:
            newest = None
        if newest and self.seen_newest is not None and newest != self.seen_newest:
            self.refresh()  # the new file goes to the top of the list
            self.status.config(text=f"New file: {os.path.basename(newest[0])} ({dt.datetime.now():%H:%M:%S})")
            self.root.bell()
        if newest:
            self.seen_newest = newest
        self.root.after(CHECK_EVERY_MS, self.check_folder)

    def run(self):
        self.refresh()
        try:
            start_server(self.folder)
            self.server_note = f"Extension link on port {SERVER_PORT}"
        except OSError:  # already running (another copy open?)
            self.server_note = f"Port {SERVER_PORT} is in use: is another RKT Helper open?"
        self.status.config(text=f"{self.status.cget('text')}  ·  {self.server_note}")
        self.root.after(CHECK_EVERY_MS, self.check_folder)
        self.root.mainloop()


def main():
    p = argparse.ArgumentParser(description=APP_NAME)
    p.add_argument("--folder", default=DEFAULT_FOLDER, help=f"folder to read (default {DEFAULT_FOLDER})")
    p.add_argument("--count", type=int, default=DEFAULT_COUNT, help="how many of the newest files to read")
    p.add_argument("--dump", action="store_true", help="print the newest files as text and exit (no window)")
    p.add_argument("--serve", action="store_true", help="only the link for the extension, no window (for testing)")
    args = p.parse_args()

    if args.serve:
        start_server(args.folder)
        print(f"Serving {args.folder} on http://127.0.0.1:{SERVER_PORT}/rkt/recent (Ctrl+C to stop)")
        threading.Event().wait()
        return

    if args.dump:
        for path in latest_files(args.folder, args.count):
            info = parse_file(path)
            print(as_text(info))
            if not info["error"]:
                e = rkt_extras(info["root"])
                print(f"  --- for eVisionCare (Keratometry note) ---\n{e['kmNote']}\n  --- (PD note) ---\n{e['pdNote']}")
            print()
        return

    App(args.folder, args.count).run()


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # a windowed exe has no console: show the error instead of vanishing
        try:
            import tkinter.messagebox as mb
            mb.showerror(APP_NAME, str(e))
        except Exception:
            print(e, file=sys.stderr)
        sys.exit(1)
