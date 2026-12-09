"""Print the IQAC report form using its original A4 letterhead."""
from datetime import date
from io import BytesIO
from xml.sax.saxutils import escape

from report_documents import ROOT, ReportError, validate_pdf


def supports_text(programme, answers):
    # The template's built-in Latin font covers common English punctuation.
    # Use the Word converter for scripts requiring additional font shaping.
    try:
        " ".join([programme["name"], *answers.values()]).encode("cp1252")
    except UnicodeEncodeError:
        return False
    return True


def template_pdf(programme, answers, poster, photos):
    from PIL import Image, ImageOps
    from pypdf import PdfReader, PdfWriter
    from reportlab.lib.enums import TA_CENTER
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import (BaseDocTemplate, Frame, Image as PDFImage,
                                    PageTemplate, Paragraph, Spacer, Table, TableStyle)

    letterhead = PdfReader(ROOT / "report_templates/letterhead.pdf")
    width = float(letterhead.pages[0].mediabox.width)
    height = float(letterhead.pages[0].mediabox.height)
    left = bottom = 25.4 * mm
    printable = width - 2 * left
    first_top = 52 * mm
    continuation_top = 25.4 * mm
    output = BytesIO()
    doc = BaseDocTemplate(output, pagesize=(width, height), title=f"{programme['name']} – Programme Report")

    def frame(top):
        return Frame(left, bottom, printable, height - top - bottom,
                     leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)

    doc.addPageTemplates([PageTemplate("Letterhead", [frame(first_top)], autoNextPageTemplate="Continuation"),
                          PageTemplate("Continuation", [frame(continuation_top)])])

    body = ParagraphStyle("IQAC body", fontName="Times-Roman", fontSize=10.5, leading=14)
    title = ParagraphStyle("IQAC title", parent=body, alignment=TA_CENTER, fontSize=11)
    grid = TableStyle([("BOX", (0, 0), (-1, -1), 0.65, "#202020"),
                       ("INNERGRID", (0, 0), (-1, -1), 0.5, "#202020"),
                       ("VALIGN", (0, 0), (-1, -1), "TOP"),
                       ("LEFTPADDING", (0, 0), (-1, -1), 6),
                       ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                       ("TOPPADDING", (0, 0), (-1, -1), 5),
                       ("BOTTOMPADDING", (0, 0), (-1, -1), 5)])

    def para(text, style=body):
        return Paragraph(escape(text).replace("\n", "<br/>"), style)

    def named(label, value=""):
        content = f"<b>{escape(label)}</b>"
        if value:
            content += "<br/>" + escape(value).replace("\n", "<br/>")
        return Paragraph(content, body)

    def picture(content, limit_width, limit_height):
        stream = BytesIO(content)
        try:
            with Image.open(stream) as image:
                w, h = image.size
                if image.getexif().get(274, 1) != 1:
                    with ImageOps.exif_transpose(image) as oriented:
                        w, h = oriented.size
                        stream = BytesIO()
                        # Retain the source format, including support for CMYK JPEGs.
                        oriented.save(stream, format=image.format, quality=95)
                        stream.seek(0)
                else:
                    image.load()
                    stream.seek(0)
        except (OSError, ValueError) as error:
            raise ReportError(400, "An event image could not be opened. Export it as JPG or PNG and upload it again.") from error
        ratio = min(limit_width * mm / w, limit_height * mm / h)
        image = PDFImage(stream, width=w * ratio, height=h * ratio)
        image.hAlign = "CENTER"
        return image

    def box(rows, widths=None, split_in_row=True):
        return Table(rows, colWidths=widths or [printable], style=grid,
                     splitByRow=1, splitInRow=int(split_in_row))

    story = [
        box([[Paragraph("<b>Title of the Event:</b> " + escape(programme["name"]), title)]]),
        box([[named("Date:", date.fromisoformat(programme["date"]).strftime("%d/%m/%Y")),
              named("Venue:", answers.get("venue", "")),
              named("Number of Participants:", answers.get("participants", "")),
              named("Type:", answers.get("event_type", ""))]],
            [printable * share for share in (0.16, 0.34, 0.25, 0.25)]),
        box([[[named("Poster of the Event:"), Spacer(1, 5), picture(poster, 148, 173)]]],
            split_in_row=False)
    ]
    for label, key in (("Objective & Expected Outcome:", "objective_outcome"),
                       ("Profile of the Resource Person:", "resource_profile"),
                       ("Brief Summary of the Event:", "summary")):
        value = answers.get(key, "")
        contents = named(label, value) if value else [named(label), Spacer(1, 18)]
        story.append(box([[contents]]))

    photo_rows = []
    for index, photo in enumerate(photos):
        contents = [picture(photo, 148, 126)]
        if index == 0:
            contents[:0] = [named("Geo-tagged photographs:"), Spacer(1, 5)]
        photo_rows.append([contents])
    story.append(box(photo_rows, split_in_row=False))
    signatures = Table([[[Spacer(1, 12), para("Signature of the Coordinator:")],
                         [Spacer(1, 12), para("Signature of the Director:")]]],
                       colWidths=[printable / 2] * 2,
                       style=TableStyle([("BOX", (0, 0), (-1, -1), 0.65, "#202020"),
                                         ("BOTTOMPADDING", (0, 0), (-1, -1), 12)]))
    story.append(signatures)
    doc.build(story)

    writer = PdfWriter()
    for index, page in enumerate(PdfReader(BytesIO(output.getvalue())).pages):
        page.merge_page(letterhead.pages[0 if index == 0 else 1], over=False)
        writer.add_page(page)
    result = BytesIO()
    writer.write(result)
    content = result.getvalue()
    validate_pdf(content)
    return content
