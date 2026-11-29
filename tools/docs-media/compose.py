"""Builds docs/images/ from the nested-shell screenshots (run by make-docs-media.sh).

Outputs:
  where.png     the top bar, with the extension's icon pointed out
  demo.gif      the scripted demo, one captioned frame per step
  <feature>.png the popup alone, for the README's feature list
"""
import json
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(sys.argv[1])
SHOTS = ROOT / 'build' / 'shots'
OUT = ROOT / 'docs' / 'images'
ACCENT = (230, 120, 70)

# step name: (caption, milliseconds shown in the GIF)
STEPS = {
    '01-desktop': ('It lives in the top bar: click the Claude icon, or press Super+Alt+C', 2800),
    '02-open': ('One row shows Session and Weekly usage; maximize it for bars and reset times', 3000),
    '03-slash': ('Type / for commands: Claude Code\'s own and the popup\'s', 2400),
    '04-mention': ('Type @ to attach files from the working folder', 2400),
    '05-typed': ('Enter sends; Shift+Enter starts a new line', 1800),
    '06-thinking': ('Claude Code works on it…', 1300),
    '07-tools': ('…with its tools: each call is a line you can open', 1700),
    '08-streaming': ('The reply streams in, with Markdown', 1400),
    '09-reply': ('Token usage under each reply, context meter in the toolbar', 3200),
    '10-quick': ('Quick mode: no tools, about 15× fewer tokens for simple questions', 3200),
    '11-chats': ('Several chats can run at once: click the title to switch or resume', 3200),
    '12-approval': ('When Claude needs permission, you decide: Allow or Deny, right in the chat', 3600),
    '13-folders': ('Click the folder in the header to switch the folder Claude works in', 3200),
    '14-review': ('A review is a chat in a repository: Source → Target, Fetch and Review; no pull request needed', 0),  # not in the GIF
    '15-new': ('+ starts a chat: here, in another folder, or to review a repository', 0),  # not in the GIF
    '16-mcp': ('MCP servers: add, sign in to and remove them, with a status dot for each', 2600),
    '17-plugins': ('Plugins: search the marketplaces and install with one click', 2600),
    '18-skills': ('Skills: see yours, edit them, or write a new one', 2600),
    '19-signin': ('Not signed in? Choose how: your Claude account, the Console, SSO or an API key', 0),  # not in the GIF
}
# README screenshots: file name -> step
FEATURES = {
    'plan-usage': '02-open',
    'chat': '09-reply',
    'commands': '03-slash',
    'mentions': '04-mention',
    'quick-mode': '10-quick',
    'approval': '12-approval',
    'folders': '13-folders',
    'chats': '11-chats',
    'review': '14-review',
    'new-chat': '15-new',
    'mcp': '16-mcp',
    'plugins': '17-plugins',
    'skills': '18-skills',
    'sign-in': '19-signin',
}


def font(size, bold=False):
    pattern = 'Ubuntu:bold' if bold else 'Ubuntu'
    try:
        path = subprocess.run(['fc-match', '-f', '%{file}', pattern],
                              capture_output=True, text=True, check=True).stdout
        return ImageFont.truetype(path, size)
    except (OSError, subprocess.CalledProcessError):
        return ImageFont.load_default(size)


def captioned(image, caption):
    """The image with a caption bar underneath."""
    bar = 54
    out = Image.new('RGB', (image.width, image.height + bar), (24, 24, 26))
    out.paste(image, (0, 0))
    draw = ImageDraw.Draw(out)
    f = font(19)
    w = draw.textlength(caption, font=f)
    draw.text(((image.width - w) / 2, image.height + (bar - 22) / 2), caption, font=f, fill=(240, 240, 240))
    return out


def ring(draw, box, pad=7, width=4):
    x, y, w, h = box
    draw.rounded_rectangle((x - pad, y - pad, x + w + pad, y + h + pad), radius=(h + 2 * pad) // 2,
                           outline=ACCENT, width=width)


def main():
    bounds = [json.loads(line) for line in (ROOT / 'build' / 'docs-media' / 'bounds.jsonl').read_text().splitlines()]
    names = sorted(STEPS)
    shots = {name: Image.open(SHOTS / f'docs-{name}.png').convert('RGB') for name in names}
    where = dict(zip(names, bounds))
    OUT.mkdir(parents=True, exist_ok=True)

    # One crop for every GIF frame, so the animation doesn't jump: from the
    # popup's left edge (minus a margin) to the right edge, top to its lowest bottom.
    menus = [b['menu'] for b in bounds if b['menu']]
    left = max(0, min(m[0] for m in menus) - 30)
    bottom = min(shots[names[0]].height, max(m[1] + m[3] for m in menus) + 20)
    right = shots[names[0]].width

    frames, durations = [], []
    for name in names:
        if STEPS[name][1] == 0:
            continue
        image = shots[name].crop((left, 0, right, bottom))
        if name == '01-desktop':
            ix, iy, iw, ih = where[name]['icon']
            ring(ImageDraw.Draw(image), (ix - left, iy, iw, ih))
        caption, ms = STEPS[name]
        frames.append(captioned(image, caption))
        durations.append(ms)
    palette_frames = [f.quantize(colors=255, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
                      for f in frames]
    palette_frames[0].save(OUT / 'demo.gif', save_all=True, append_images=palette_frames[1:],
                           duration=durations, loop=0, optimize=True, disposal=1)

    # The top bar with the icon pointed out.
    desktop = shots['01-desktop']
    ix, iy, iw, ih = where['01-desktop']['icon']
    crop_left = max(0, ix - 560)
    image = desktop.crop((crop_left, 0, desktop.width, 150))
    draw = ImageDraw.Draw(image)
    cx = ix - crop_left + iw / 2
    ring(draw, (ix - crop_left, iy, iw, ih))
    label = 'Claude Dock: click here, or press Super+Alt+C'
    f = font(20, bold=True)
    tw = draw.textlength(label, font=f)
    tx, ty = max(10, cx - tw - 40), 100
    draw.rounded_rectangle((tx - 12, ty - 10, tx + tw + 12, ty + 34), radius=10, fill=(24, 24, 26), outline=ACCENT, width=2)
    draw.text((tx, ty), label, font=f, fill=(245, 245, 245))
    draw.line((tx + tw + 12, ty + 12, cx, iy + ih + 12), fill=ACCENT, width=4)
    draw.polygon([(cx, iy + ih + 6), (cx - 9, iy + ih + 20), (cx + 9, iy + ih + 20)], fill=ACCENT)
    image.save(OUT / 'where.png', optimize=True)

    # The popup alone, for each feature.
    for file, name in FEATURES.items():
        x, y, w, h = where[name]['menu']
        shots[name].crop((x - 2, y - 2, x + w + 2, y + h + 2)).save(OUT / f'{file}.png', optimize=True)

    # The toolbar alone, magnified, with its icons: the README names them. Taken from
    # the step where a message is typed, so the send button is lit.
    x, y, w, h = where['05-typed']['toolbar']
    bar = shots['05-typed'].crop((x - 6, y - 4, x + w + 6, y + h + 4))
    bar.resize((bar.width * 2, bar.height * 2), Image.LANCZOS).save(OUT / 'toolbar.png', optimize=True)

    for path in sorted(OUT.iterdir()):
        print(f'{path.relative_to(ROOT)}  {path.stat().st_size // 1024} KB')


main()
