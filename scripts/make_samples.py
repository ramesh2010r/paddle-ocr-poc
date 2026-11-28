"""Generate synthetic sample invoices with exact ground truth.

Produces a digital PDF, a two-page PDF, a scanned-looking PNG and a
photo-like JPG, each with a matching .txt. Because the text is generated,
the ground truth is exact. Use these to check the tool works; benchmark
with your own invoices.

Run inside the app image (it has PyMuPDF and Pillow):
    docker run --rm -v "$PWD:/w" -w /w ocrbench:latest python scripts/make_samples.py samples
"""

import random
import sys
from pathlib import Path

import fitz
from PIL import Image, ImageFilter

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "samples")
OUT.mkdir(parents=True, exist_ok=True)

SELLERS = [("ABC STORES PVT LTD", "12 MG Road, Bengaluru 560001", "29ABCDE1234F1Z5"),
           ("GREENFIELD AGRO SUPPLIES", "Plot 7, Sector 18, Gurugram 122015", "06AAGCG4321K1Z2")]
ITEMS = ["Urea 45kg bag", "DAP fertiliser 50kg", "Hybrid maize seed 4kg", "Drip irrigation kit",
         "Neem oil 1L", "Sprayer pump 16L", "Potash 25kg bag", "Wheat seed HD-2967 40kg",
         "Mulching film 400m", "Zinc sulphate 5kg"]


def invoice_lines(seed: int, n_items: int):
    rnd = random.Random(seed)
    seller = SELLERS[seed % len(SELLERS)]
    lines = [seller[0], seller[1], f"GSTIN: {seller[2]}", "TAX INVOICE",
             f"Invoice No: INV-{1000 + seed}", f"Date: {rnd.randint(1, 28):02d}/{rnd.randint(1, 12):02d}/2026",
             "Bill To: Rahul Traders, Indore", "Item  Qty  Rate  Amount"]
    total = 0.0
    rows = []
    for i in range(n_items):
        item = ITEMS[(seed + i) % len(ITEMS)]
        qty = rnd.randint(1, 20)
        rate = rnd.choice([120.0, 250.0, 499.0, 1350.0, 1875.5, 2200.0])
        amt = qty * rate
        total += amt
        rows.append((item, qty, rate, amt))
    for item, qty, rate, amt in rows:
        lines.append(f"{item}  {qty}  {rate:.2f}  {amt:.2f}")
    gst = round(total * 0.18, 2)
    lines += [f"Subtotal  {total:.2f}", f"GST 18%  {gst:.2f}", f"Total Amount  {total + gst:.2f}",
              "Thank you for your business"]
    return lines


def draw_page(page, lines):
    y = 60
    for i, ln in enumerate(lines):
        size = 16 if i == 0 else 11
        if "  " in ln:  # table-like row: spread columns
            cols = ln.split("  ")
            xs = [50, 300, 380, 470][: len(cols)]
            if len(cols) == 2:
                xs = [50, 470]
            for x, c in zip(xs, cols):
                page.insert_text((x, y), c, fontsize=size, fontname="helv")
        else:
            page.insert_text((50, y), ln, fontsize=size, fontname="hebo" if i in (0, 3) else "helv")
        y += 26 if i == 0 else 21


def gt_text(lines):
    return "\n".join(" ".join(ln.split("  ")) for ln in lines) + "\n"


def make_pdf(name, pages_lines):
    doc = fitz.open()
    for lines in pages_lines:
        page = doc.new_page(width=595, height=842)  # A4 points
        draw_page(page, lines)
    doc.save(OUT / f"{name}.pdf")
    doc.close()
    (OUT / f"{name}.txt").write_text("\n".join(gt_text(p).strip() for p in pages_lines) + "\n", encoding="utf-8")


def make_image(name, lines, ext, rotate, blur, dpi):
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    draw_page(page, lines)
    pix = page.get_pixmap(dpi=dpi)
    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    doc.close()
    if rotate:
        img = img.rotate(rotate, expand=True, fillcolor=(250, 250, 246), resample=Image.BICUBIC)
    if blur:
        img = img.filter(ImageFilter.GaussianBlur(blur))
    if ext == "jpg":
        img.save(OUT / f"{name}.jpg", quality=72)
    else:
        img.save(OUT / f"{name}.png")
    (OUT / f"{name}.txt").write_text(gt_text(lines), encoding="utf-8")


make_pdf("sample-invoice-digital", [invoice_lines(1, 5)])
make_pdf("sample-invoice-2pages", [invoice_lines(2, 8), invoice_lines(3, 6)])
make_image("sample-invoice-scan", invoice_lines(4, 6), "png", rotate=0.8, blur=0.6, dpi=200)
make_image("sample-invoice-photo", invoice_lines(5, 4), "jpg", rotate=-1.5, blur=1.0, dpi=150)
print("wrote", sorted(p.name for p in OUT.iterdir()))
