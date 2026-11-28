Scripts that produce the images in `docs/images/` (run `make docs-media`).

`steps/*.js` are evaluated in order inside a headless nested GNOME Shell (see
`../nested-shell.sh`), and a screenshot is taken after each. They script the
conversation (no request goes to Claude), so the images are reproducible and
cost nothing; everything else is the real extension UI. `compose.py` crops,
captions and combines the screenshots.

`compose.py` needs Pillow: `pip install -r tools/docs-media/requirements.txt`.
