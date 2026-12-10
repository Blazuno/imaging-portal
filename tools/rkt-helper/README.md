# RKT Helper (test version)

A small Windows window that reads the newest files from the RKT export folder, `C:/DATA/RKT/TXT`. The files are XML. It needs only plain Python 3, no extra packages. The tray icon will be added back at the end, once the plan is confirmed.

- **Window:** the 5 newest files on the left, newest first. On the right is the selected file's whole XML tree, with elements, attributes and values.
  - **Copy as text** copies it as `path = value` lines.
  - **Refresh** and **Open folder** do what they say.
  - Closing the window quits.
- **New files:** the folder is checked every 3 seconds. A new file goes to the top of the list by itself, with a beep and "New file: …" at the top.
- **Text encodings:** UTF-16 (what the Nidek ARK-1 writes) and UTF-8 are recognised from the start of the file. Otherwise the encoding named in the XML is used, e.g. Shift_JIS; without one, it tries UTF-8, then Windows-1252. A file that isn't valid XML is marked "(!)" with the reason.

## What eVisionCare's own import leaves out

eVisionCare's built-in XML import fills in the medians (AR and K) and the PD, but misses the rest of what the RKT records. For the selected file, the helper shows what the extension will add, in the box above the XML tree:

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
- `/rkt/latest`: just the newest file. It's reachable from this computer only, and ordinary web pages can't read it. If the status line says the port is in use, another copy of the helper is already open.

**Version:** the window title shows it, e.g. `RKT Helper v2`. v2 lays the runs out as a grid. With an older helper, the extension's popup (RKT runs) says so: replace the helper (or rebuild the exe) and restart it.

## Run it with Python (to test)

```
python rkt_helper.py
```

Options:
- `--folder "D:/other/folder"`: read another folder, e.g. a copy of some files.
- `--count 10`: read more files.
- `--dump`: print the newest files as text in the console and exit, without the window.
- `--serve`: only answer the extension (no window), until Ctrl+C. Handy for testing.

## Make the .exe (auto-py-to-exe)

1. `pip install auto-py-to-exe`, then run `auto-py-to-exe`.
2. **Script location:** `rkt_helper.py`.
3. **Onefile:** One File.
4. **Console window:** Window Based (hide the console).
5. **Convert .py to .exe.** The exe is in the `output` folder.
