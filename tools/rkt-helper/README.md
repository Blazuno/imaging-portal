# RKT Helper

A small background app for the exam computer. It sits in the Windows tray (near the clock) with no window, and lets the eVisionCare extension read the newest RKT (Nidek ARK-1) files in `C:/DATA/RKT/TXT`. The files are XML.

- **Tray icon** (a blue eye). Right-click it for:
  - the version, the folder and how many files it sees, and when the extension last asked;
  - **Open folder**;
  - **Start with Windows**: tick it once, and it starts by itself at sign-in;
  - **Quit**.
- **Light on resources:** it does nothing until the extension asks, which only happens while an exam screen with imported values is open. Each file is read once and kept in memory until it changes. There's no polling of the folder and no window.
- **One copy:** starting it again while it's running just says it's already running.
- **Text encodings:** UTF-16 (what the Nidek ARK-1 writes) and UTF-8 are recognised from the start of the file. Otherwise the encoding named in the XML is used, e.g. Shift_JIS; without one, it tries UTF-8, then Windows-1252. A file that isn't valid XML is skipped.

## What eVisionCare's own import leaves out

eVisionCare's built-in XML import fills in the medians (AR and K) and the PD, but misses the rest of what the RKT records. The extension adds:

- **Note next to Keratometry:** every individual run, one per line, laid out as a grid (AR runs, a blank line, then KM runs):
  ```
  AR OD #1  +1.25  -2.25  x021  CI9
  AR OD #2  +1.25  -2.25  x020  CI9
  AR OS #1  +1.00  -2.25  x170  CI9
  ...

  KM OD #1  K1 42.00@018 (8.03)  K2 44.25@108 (7.61)
  KM OS #1  K1 42.00@172 (8.05)  K2 44.50@082 (7.59)
  ...
  ```
  - **AR:** sphere, cylinder, axis and confidence index.
  - **KM:** K1 and K2 power@axis, with the radius in mm in brackets.
- **Note next to PD:** `Pupil size: OD 6.2 mm, OS 5.5 mm`.
- **Left out on purpose:** trial lens, contact lens and AR peripheral values.

**Link to the extension:** while the helper is open, it answers two addresses:
- `http://127.0.0.1:47321/rkt/recent`: the 5 newest readable files. Each comes with its notes, plus the values eVisionCare's own import fills in (AR and K medians, PD). The extension compares those to what eVisionCare shows for the patient on screen, to pick the file that was actually imported.
- `/rkt/latest`: just the newest file. It's reachable from this computer only, and ordinary web pages can't read it. 

**Version:** shown at the top of the tray menu, e.g. `RKT Helper v3`. v2 laid the runs out as a grid; v3 is the tray-only version. With an older helper, the extension's popup (RKT runs) says so: replace the helper (or rebuild the exe) and restart it.

## Run it with Python (to test)

```
pip install pystray pillow
pythonw rkt_helper.py
```

`pythonw` starts it without a console window. Options:
- `--folder "D:/other/folder"`: read another folder, e.g. a copy of some files.
- `--dump`: print the newest files and their notes in the console, then exit (no tray). `--count 10` prints more files.
- `--serve`: no tray icon; answer the extension from the console until Ctrl+C. Handy for testing.

**"No module named pystray" / no tray icon:** the helper keeps running without the icon (the extension still works) and says why. Usually pystray was installed into a different Python than the one running the helper (e.g. `pip` belongs to one Python, `pythonw` to another). The message shows which Python is running it and offers to install pystray and Pillow into that one. To do it yourself, run the command it shows, e.g. `"C:\...\Python312\python.exe" -m pip install pystray pillow`, then start the helper again.

## Make the .exe (auto-py-to-exe)

1. `pip install auto-py-to-exe pystray pillow`, then run `auto-py-to-exe`.
2. **Script location:** `rkt_helper.py`.
3. **Onefile:** One File.
4. **Console window:** Window Based (hide the console).
5. **Advanced → --hidden-import:** add `pystray._win32` (pystray picks its Windows part at run time, so the packager can miss it). Install pystray and Pillow into the **same Python that runs auto-py-to-exe**, or the .exe is built without them (it then says so when it starts).
6. **Convert .py to .exe.** The exe is in the `output` folder.
7. Copy it to the exam computer, run it once, then right-click the tray icon and tick **Start with Windows**.

If the old windowed helper is set to start with Windows (e.g. a shortcut in the Startup folder), remove that so only the new one starts.
