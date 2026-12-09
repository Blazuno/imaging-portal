# RKT Helper (test version)

A small Windows tray app that reads the newest files from the RKT export folder, `C:/DATA/RKT/TXT`. The files are XML.

- **Tray icon:** a round blue "R" in the system tray. Double-click it, or right-click → **Show latest files**.
- **Window:** the 5 newest files on the left, newest first. On the right is the selected file's whole XML tree, with elements, attributes and values. **Copy as text** copies it as `path = value` lines. Closing the window (X) hides it back to the tray.
- **New files:** the folder is checked every 3 seconds. A Windows notification appears when a new file arrives.
- **Right-click menu:** Show latest files, Refresh, Open folder, Quit.
- **Text encodings:** the encoding named in the XML is used, e.g. Shift_JIS from Japanese-made machines. Without one, it tries UTF-8, then Windows-1252. A file that isn't valid XML is marked "(!)" with the reason.

What to pull out of the XML comes next; for now it shows everything.

## Run it with Python (to test)

```
pip install -r requirements.txt
python rkt_helper.py
```

Options:
- `--folder "D:/other/folder"`: read another folder, e.g. a copy of some files.
- `--count 10`: read more files.
- `--dump`: print the newest files as text in the console and exit, without the tray.

## Make the .exe (auto-py-to-exe)

1. `pip install auto-py-to-exe`, then run `auto-py-to-exe`.
2. **Script location:** `rkt_helper.py`.
3. **Onefile:** One File.
4. **Console window:** Window Based (hide the console).
5. **Advanced → hidden-import:** `pystray._win32`. pystray picks its Windows part at run time, so the exe needs to be told to include it.
6. **Convert .py to .exe.** The exe is in the `output` folder.

To start it with Windows, put a shortcut to the exe in `shell:startup` (press Win+R, type `shell:startup`, press Enter).
