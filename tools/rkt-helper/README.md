# RKT Helper (test version)

A small Windows window that reads the newest files from the RKT export folder, `C:/DATA/RKT/TXT`. The files are XML. It needs only plain Python 3, no extra packages. The tray icon will be added back at the end, once the plan is confirmed.

- **Window:** the 5 newest files on the left, newest first. On the right is the selected file's whole XML tree, with elements, attributes and values.
  - **Copy as text** copies it as `path = value` lines.
  - **Refresh** and **Open folder** do what they say.
  - Closing the window quits.
- **New files:** the folder is checked every 3 seconds. A new file goes to the top of the list by itself, with a beep and "New file: …" at the top.
- **Text encodings:** UTF-16 (what the Nidek ARK-1 writes) and UTF-8 are recognised from the start of the file. Otherwise the encoding named in the XML is used, e.g. Shift_JIS; without one, it tries UTF-8, then Windows-1252. A file that isn't valid XML is marked "(!)" with the reason.

What to pull out of the XML comes next; for now it shows everything.

## Run it with Python (to test)

```
python rkt_helper.py
```

Options:
- `--folder "D:/other/folder"`: read another folder, e.g. a copy of some files.
- `--count 10`: read more files.
- `--dump`: print the newest files as text in the console and exit, without the window.

## Make the .exe (auto-py-to-exe)

1. `pip install auto-py-to-exe`, then run `auto-py-to-exe`.
2. **Script location:** `rkt_helper.py`.
3. **Onefile:** One File.
4. **Console window:** Window Based (hide the console).
5. **Convert .py to .exe.** The exe is in the `output` folder.
