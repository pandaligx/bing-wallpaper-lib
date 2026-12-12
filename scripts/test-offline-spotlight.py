"""Read the actual offline window, select Spotlight, and check its archived dates."""
import csv
import calendar
import io
import json
import re
import subprocess
import sys
import time
from pathlib import Path

from PIL import Image, ImageChops, ImageOps, ImageStat

evidence = Path(sys.argv[1])
window = subprocess.check_output(["xdotool", "search", "--onlyvisible", "--name", "必应每日壁纸库"], text=True).splitlines()[-1]
records = [row for name in ("windows-spotlight.json", "windows-spotlight-history.json", "windows-spotlight-history-2024.json",
                               "windows-spotlight-supplement.json")
           for row in json.loads((Path("assets/data") / name).read_text())["images"]]
count = len({row["id"] for row in records})
oldest = min(row["date"] for row in records)


def frame():
    raw = subprocess.check_output(["import", "-silent", "-window", window, "png:-"], timeout=8)
    return Image.open(io.BytesIO(raw)).convert("RGB")


def read_words(image, box):
    area = ImageOps.grayscale(image.crop(box))
    scaled = area.resize((area.width * 3, area.height * 3))
    stream = io.BytesIO()
    scaled.save(stream, "PNG")
    data = subprocess.check_output(["tesseract", "stdin", "stdout", "--psm", "11", "tsv"],
                                   input=stream.getvalue(), stderr=subprocess.DEVNULL, timeout=8)
    words = {}
    for item in csv.DictReader(io.StringIO(data.decode()), delimiter="\t"):
        word = item["text"].lower().strip("()[]|., ")
        if word:
            point = (box[0] + (int(item["left"]) + int(item["width"])/2)/3,
                     box[1] + (int(item["top"]) + int(item["height"])/2)/3)
            if word not in words or words[word][1] < point[1]:
                words[word] = point
    return words


def find(name, box, predicate, scroll_at=None):
    deadline = time.monotonic() + 24
    while time.monotonic() < deadline:
        shot = frame()
        words = read_words(shot, box)
        if predicate(words):
            shot.save(evidence / (name + ".png"))
            print(name, sorted(words), flush=True)
            return words
        if scroll_at:
            subprocess.run(["xdotool", "mousemove", "--window", window, *map(str, scroll_at),
                            "click", "--repeat", "3", "5"], check=True)
        time.sleep(.4)
    shot.save(evidence / (name + "-failed.png"))
    raise AssertionError((name, sorted(words)))


def click(point):
    x, y = map(round, point)
    subprocess.run(["xdotool", "mousemove", "--window", window, str(x), str(y), "click", "1"], check=True)


tab_box = (12, 25, 204, 220)
tabs = find("01-home", tab_box, lambda w: "spotlight" in w)
click(tabs["spotlight"])
year = oldest[:4]
sidebar = find("02-spotlight", (0, 25, 212, 730), lambda w: year in w and any(re.sub(r"[^0-9]", "", t) == str(count) for t in w))
# In this fixed 1160-DIP window the first card begins at (222, 466).
# Sample only its top-right corner; the pointer and caption are outside it.
corner = (441, 470, 521, 506)
def move_to(x, y):
    subprocess.run(["xdotool", "mousemove", "--window", window, str(x), str(y)], check=True)
    time.sleep(.5)

move_to(155, 160)
plain = frame().crop(corner)
move_to(360, 540)
hovered = frame()
hovered.save(evidence / "02a-hover.png")
def changed(region):
    diff = ImageChops.difference(plain, region)
    return sum(max(pixel) > 16 for pixel in diff.getdata())

assert changed(hovered.crop(corner)) >= 140, "Hover did not paint a resolution badge in the card corner"
move_to(155, 160)
cleared = frame()
cleared.save(evidence / "02b-leave.png")
assert changed(cleared.crop(corner)) <= 12, "The card badge remained visible after mouse leave"
print("PASS: native Spotlight hover paints the resolution badge and mouse leave removes it", flush=True)
subprocess.run(["xdotool", "mousemove", "--window", window, "620", "505", "click", "--repeat", "14", "5"], check=True)
scrolled = find("03-scrolled", tab_box, lambda w: "spotlight" in w)
assert abs(scrolled["spotlight"][1] - tabs["spotlight"][1]) <= 2, "Source selector moved with the gallery"
click(sidebar[year])
month = calendar.month_name[int(oldest[5:7])].lower()
# The current year stays expanded. Its February can be visible before the
# oldest year's February scrolls into view. The oldest group has no successor.
def oldest_month_visible(words):
    return year in words and month in words and words[month][1] > words[year][1]


months = find("03-expanded", (0, 245, 198, 730), oldest_month_visible, scroll_at=(110, 650))
click(months[month])
find("04-month", (170, 22, 780, 750), lambda w: any(oldest in re.sub(r"[^0-9-]", "", s) for s in w))
# A date label alone previously passed on an entirely empty grid. Inspect the
# first three photographs above the labels, excluding borders and hover text.
deadline = time.monotonic() + 4
while True:
    archive = frame()
    detail = [max(ImageStat.Stat(archive.crop((x, 176, x + 140, 210))).stddev)
              for x in (295, 605, 915)]
    if min(detail) > 2 or time.monotonic() >= deadline:
        break
    time.sleep(.1)
archive.save(evidence / "05-offline-photos.png")
assert min(detail) > 2, f"Offline archive has blank photos: {detail}"
print(f"PASS: {count} unique offline Spotlight originals, stationary selector, archive date {oldest}, visible photos {detail}")
