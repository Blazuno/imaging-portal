"""
RKT Helper (test version)

Sits in the Windows tray and keeps an eye on the RKT export folder
(C:/DATA/RKT/TXT). It reads the newest 5 files there (they're XML) and shows
what's inside each one. What to pull out of the XML will be added next; for
now it shows the whole XML tree so we can see the layout.

Tray icon:
  - double-click (or "Show latest files"): opens the window
  - "Refresh", "Open folder", "Quit"
  - a Windows notification pops up when a new file arrives

Run:     python rkt_helper.py
Options: python rkt_helper.py --folder "D:/somewhere/else" --count 5
Build:   see README.md (auto-py-to-exe, one file, window based)
"""

import argparse
import datetime as dt
import os
import queue
import re
import sys
import xml.etree.ElementTree as ET

APP_NAME = "RKT Helper"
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
    The file as text. Uses the encoding named in the XML declaration (RKT
    machines may write e.g. Shift_JIS, which Python's XML parser can't read by
    itself), else UTF-8 (with or without BOM), else Windows-1252.
    """
    with open(path, "rb") as f:
        raw = f.read()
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
    ('Data/R/Sphere', '-1.25') or ('Data/R/Sphere@unit', 'D').
    """
    out = []

    def walk(el, path):
        here = f"{path}/{local(el.tag)}" if path else local(el.tag)
        for k, v in el.attrib.items():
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
# Window (tkinter) + tray icon (pystray)
# ---------------------------------------------------------------------------

def make_icon_image():
    """A simple round 'R' icon, drawn in code so no image file is needed."""
    from PIL import Image, ImageDraw, ImageFont
    size = 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse((2, 2, size - 2, size - 2), fill=(57, 60, 127, 255))
    try:
        font = ImageFont.truetype("arialbd.ttf", 38)
    except OSError:
        font = ImageFont.load_default()
    d.text((size / 2, size / 2), "R", fill="white", font=font, anchor="mm")
    return img


class App:
    def __init__(self, folder, count):
        import tkinter as tk
        from tkinter import ttk

        self.tk, self.ttk = tk, ttk
        self.folder = folder
        self.count = count
        self.files = []          # parsed infos, newest first
        self.seen_newest = None  # (path, mtime) of the newest file last time we looked
        self.jobs = queue.Queue()  # tray thread -> tk thread
        self.icon = None

        self.root = tk.Tk()
        self.root.title(f"{APP_NAME} - {folder}")
        self.root.geometry("980x560")
        self.root.protocol("WM_DELETE_WINDOW", self.hide)  # X hides to the tray
        self.build_window()
        self.root.withdraw()  # start in the tray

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

    def show(self):
        self.refresh()
        self.root.deiconify()
        self.root.lift()
        self.root.focus_force()

    def hide(self):
        self.root.withdraw()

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
        info = self.selected()
        if not info:
            return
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
            if self.icon:
                self.icon.notify(f"New file: {os.path.basename(newest[0])}", APP_NAME)
            if self.root.state() != "withdrawn":
                self.refresh()
        if newest:
            self.seen_newest = newest
        self.root.after(CHECK_EVERY_MS, self.check_folder)

    # ---- tray ---------------------------------------------------------------
    def pump(self):
        """Runs what the tray menu asked for, on the window's own thread."""
        try:
            while True:
                self.jobs.get_nowait()()
        except queue.Empty:
            pass
        self.root.after(150, self.pump)

    def quit(self):
        if self.icon:
            self.icon.stop()
        self.root.destroy()

    def run(self):
        import pystray
        ask = lambda fn: (lambda icon, item: self.jobs.put(fn))  # noqa: E731
        menu = pystray.Menu(
            pystray.MenuItem("Show latest files", ask(self.show), default=True),
            pystray.MenuItem("Refresh", ask(self.refresh)),
            pystray.MenuItem("Open folder", ask(self.open_folder)),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Quit", ask(self.quit)),
        )
        self.icon = pystray.Icon("rkt_helper", make_icon_image(), APP_NAME, menu)
        self.icon.run_detached()  # tray on its own thread; tkinter keeps the main thread
        self.root.after(150, self.pump)
        self.root.after(500, self.check_folder)
        self.root.mainloop()


def main():
    p = argparse.ArgumentParser(description=APP_NAME)
    p.add_argument("--folder", default=DEFAULT_FOLDER, help=f"folder to read (default {DEFAULT_FOLDER})")
    p.add_argument("--count", type=int, default=DEFAULT_COUNT, help="how many of the newest files to read")
    p.add_argument("--dump", action="store_true", help="print the newest files as text and exit (no tray)")
    args = p.parse_args()

    if args.dump:
        for path in latest_files(args.folder, args.count):
            print(as_text(parse_file(path)))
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
