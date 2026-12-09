"""Build programme reports with the institution's Word template."""
import io
import logging
import os
import shutil
import subprocess
import tempfile
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parent
TEMPLATE = ROOT / "report_templates/programme-report.docx"
MAX_UPLOAD = 4_000_000
MAX_PDF = 32_000_000
WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PDF = "application/pdf"


class ReportError(Exception):
    code = None

    def __init__(self, status, message):
        self.status = status
        self.message = message


def local_store():
    path = os.getenv("IQAC_REPORT_LOCAL_DIR")
    return Path(path) if path and not os.getenv("VERCEL") else None


def vercel_oidc_available():
    from vercel.headers import get_headers

    headers = get_headers() or {}
    return bool(headers.get("x-vercel-oidc-token") or os.getenv("VERCEL_OIDC_TOKEN")
                or os.getenv("VERCEL_OIDC_TOKEN_FILE"))


def storage_ready():
    if local_store() or any(os.getenv(name, "").strip() for name in
                            ("BLOB_READ_WRITE_TOKEN", "VERCEL_BLOB_READ_WRITE_TOKEN")):
        return True
    return bool(os.getenv("BLOB_STORE_ID", "").strip()) and vercel_oidc_available()


def converter_ready():
    endpoint = os.getenv("IQAC_REPORT_CONVERTER_URL")
    if endpoint:
        return bool(endpoint.startswith("https://") and os.getenv("IQAC_REPORT_CONVERTER_AUTH"))
    if os.getenv("VERCEL"):
        return vercel_oidc_available()
    return bool(shutil.which("soffice"))


def store(path, content, mime):
    if not storage_ready():
        raise ReportError(503, "Private report storage has not been connected.")
    root = local_store()
    if root:
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
        return path
    from vercel.blob.sync import BlobError, put_blob

    try:
        return put_blob(path, content, access="private", content_type=mime).url
    except BlobError as error:
        raise ReportError(503, "Private report storage could not save the file. Try again.") from error


def get(path):
    root = local_store()
    if root:
        return (root / path).read_bytes()
    from vercel.blob.sync import BlobError, get_blob

    try:
        return get_blob(path, access="private").body
    except (BlobError, ValueError) as error:
        raise ReportError(503, "Private report storage is unavailable. Try again.") from error


def iter_content(path) -> Iterator[bytes]:
    def chunks():
        root = local_store()
        if root:
            with (root / path).open("rb") as handle:
                while data := handle.read(65536):
                    yield data
        else:
            from vercel.blob.sync import BlobError, stream_blob

            try:
                with stream_blob(path, access="private") as response:
                    yield from response
            except (BlobError, ValueError) as error:
                raise ReportError(503, "Private report storage is unavailable. Try again.") from error

    return chunks()


def validate_docx(content):
    from lxml import etree

    try:
        with ZipFile(io.BytesIO(content)) as package:
            entries = package.infolist()
            if len(entries) > 1000 or sum(entry.file_size for entry in entries) > 64_000_000:
                raise ValueError("Package too large")
            names = set(package.namelist())
            if not {"[Content_Types].xml", "word/document.xml"} <= names:
                raise ValueError("Missing document")
            if any("vbaproject" in name.lower() or name.startswith("word/embeddings/") for name in names):
                raise ReportError(400, "Upload a Word document without macros or embedded files.")
            for name in names:
                if name.endswith(".rels"):
                    root = etree.fromstring(package.read(name), etree.XMLParser(resolve_entities=False, no_network=True))
                    if any(link.get("TargetMode") == "External" and not link.get("Type", "").endswith("/hyperlink")
                           for link in root):
                        raise ReportError(400, "Embed linked images or documents in Word before uploading.")
    except (BadZipFile, KeyError, RuntimeError, ValueError, etree.XMLSyntaxError) as error:
        raise ReportError(400, "Choose a valid .docx Word document.") from error


def validate_pdf(content):
    from pypdf import PdfReader
    from pypdf.errors import PyPdfError

    try:
        if not content.startswith(b"%PDF-") or len(content) > MAX_PDF:
            raise ValueError("Invalid PDF")
        pdf = PdfReader(io.BytesIO(content))
        if pdf.is_encrypted or not pdf.pages or len(pdf.pages) > 200:
            raise ValueError("Unsupported PDF")
    except (PyPdfError, ValueError, TypeError, OSError, RecursionError) as error:
        raise ReportError(400, "Choose an unencrypted PDF with 1 to 200 pages.") from error


def validate_image(content):
    from PIL import Image, UnidentifiedImageError

    try:
        with Image.open(io.BytesIO(content)) as image:
            mime = {"JPEG": "image/jpeg", "PNG": "image/png"}.get(image.format)
            if not mime or image.width * image.height > 50_000_000:
                raise ValueError("Unsupported image")
            image.verify()
            return mime
    except (UnidentifiedImageError, Image.DecompressionBombError, ValueError, OSError, SyntaxError) as error:
        raise ReportError(400, "Choose a valid JPG or PNG image up to 50 megapixels.") from error


def upload_type(kind, content):
    if kind == "word":
        validate_docx(content)
        return WORD
    if kind == "pdf":
        validate_pdf(content)
        return PDF
    return validate_image(content)


def trim_placeholders(cell):
    # Blank paragraphs provide handwriting space in the source template.
    # Remove these only in sections receiving generated content.
    for paragraph in cell.paragraphs[1:]:
        if not paragraph.text.strip() and not paragraph._p.xpath(".//w:drawing | .//w:pict"):
            cell._tc.remove(paragraph._p)


def append_text(cell, content):
    if content:
        trim_placeholders(cell)
        for line in content.splitlines():
            cell.add_paragraph(line, style=cell.paragraphs[0].style)


def append_images(cell, images, max_width, max_height):
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.image.exceptions import UnrecognizedImageError
    from docx.shared import Mm
    from PIL import Image, ImageOps

    trim_placeholders(cell)
    for content in images:
        with Image.open(io.BytesIO(content)) as original:
            rotation = original.getexif().get(274, 1)
            width, height = original.size
            if rotation in (5, 6, 7, 8):
                width, height = height, width
            scale = min(max_width / width, max_height / height)
            paragraph = cell.add_paragraph()
            paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            run = paragraph.add_run()
            size = {"width": Mm(width * scale), "height": Mm(height * scale)}
            if rotation == 1:
                try:
                    run.add_picture(io.BytesIO(content), **size)
                    continue
                except UnrecognizedImageError:
                    # Word's image library recognizes fewer JPEG headers than Pillow.
                    # Re-encode the copy embedded in Word and keep the uploaded original.
                    pass
            with ImageOps.exif_transpose(original) as oriented:
                exif = oriented.getexif()
                source = io.BytesIO()
                if original.format == "JPEG" and oriented.mode not in {"L", "RGB"}:
                    with oriented.convert("RGB") as compatible:
                        compatible.save(source, format="JPEG", exif=exif, quality=95)
                else:
                    oriented.save(source, format=original.format, exif=exif, quality=95)
                source.seek(0)
                run.add_picture(source, **size)


def build_word(programme, answers, poster, photos):
    from docx import Document

    document = Document(TEMPLATE)
    rows = document.tables[0].rows
    rows[0].cells[0].paragraphs[0].add_run(programme["name"])
    rows[1].cells[0].paragraphs[1].add_run(date.fromisoformat(programme["date"]).strftime("%d/%m/%Y"))
    for index, key in enumerate(("venue", "participants", "event_type"), 1):
        if answers.get(key):
            rows[1].cells[index].paragraphs[-1].add_run(f" {answers[key]}")
    append_images(rows[2].cells[0], [poster], 148, 173)
    append_text(rows[3].cells[0], answers.get("objective_outcome"))
    append_text(rows[4].cells[0], answers.get("resource_profile"))
    append_text(rows[5].cells[0], answers.get("summary"))
    append_images(rows[6].cells[0], photos, 148, 126)
    # Let the image rows break between photos and keep each image together.
    from docx.oxml.ns import qn
    for row in (rows[2], rows[6]):
        props = row._tr.trPr
        if props is not None:
            for marker in props.findall(qn("w:cantSplit")):
                props.remove(marker)
    output = io.BytesIO()
    document.save(output)
    return output.getvalue()


def render_in_vercel_sandbox(word):
    stage = "initialization"

    # Install from the managed Ubuntu image's signed package repositories
    # before passing any private report material into the sandbox.
    try:
        from vercel.sandbox import NetworkPolicy
        from vercel.sandbox.sync import create_sandbox

        with create_sandbox(image="vercel/sandbox/universal:latest", execution_time_limit=205) as box:
            stage = "installation"
            box.run_command("apt-get", ["update"], sudo=True, check=True, kill_after=55, capture_output=True)
            box.run_command("apt-get", ["install", "-y", "--no-install-recommends", "libreoffice-writer",
                                       "fonts-liberation", "fonts-noto-core", "fonts-crosextra-carlito",
                                       "fonts-crosextra-caladea"],
                            sudo=True, env={"DEBIAN_FRONTEND": "noninteractive"}, check=True, kill_after=90,
                            capture_output=True)
            stage = "network isolation"
            box.update_network_policy(NetworkPolicy(mode="deny-all", allow={}))
            box.run_command("mkdir", ["-p", "/tmp/iqac-report"], check=True, kill_after=5)
            stage = "document transfer"
            box.fs.write_bytes("/tmp/iqac-report/report.docx", word, mode=0o600)
            stage = "conversion"
            box.run_command("soffice", ["-env:UserInstallation=file:///tmp/iqac-report/profile", "--headless",
                                       "--convert-to", "pdf", "--outdir", "/tmp/iqac-report",
                                       "/tmp/iqac-report/report.docx"],
                            check=True, kill_after=48, capture_output=True)
            return box.fs.read_bytes("/tmp/iqac-report/report.pdf")
    except Exception as error:
        logging.getLogger(__name__).error("Uploaded Word conversion failed during %s (%s)", stage, type(error).__name__)
        raise ReportError(502, "The Vercel converter could not finish. The draft is saved. Try Prepare PDF preview again, "
                               "or download the Word draft and attach a PDF exported from Word.") from error


def to_pdf(word):
    endpoint = os.getenv("IQAC_REPORT_CONVERTER_URL")
    try:
        if endpoint:
            parsed = urlsplit(endpoint)
            token = os.getenv("IQAC_REPORT_CONVERTER_AUTH", "")
            if parsed.scheme != "https" or not parsed.hostname or not token:
                raise ReportError(503, "Configure an HTTPS report converter and its authorization header.")
            boundary = uuid4().hex
            body = (f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="report.docx"\r\n'
                    f"Content-Type: {WORD}\r\n\r\n").encode() + word + f"\r\n--{boundary}--\r\n".encode()
            request = Request(endpoint.rstrip("/") + "/forms/libreoffice/convert", data=body, headers={
                "Authorization": token, "Content-Type": f"multipart/form-data; boundary={boundary}"
            })
            with urlopen(request, timeout=65) as response:
                content = response.read(MAX_PDF + 1)
        elif os.getenv("VERCEL") and vercel_oidc_available():
            content = render_in_vercel_sandbox(word)
        elif not os.getenv("VERCEL") and shutil.which("soffice"):
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = root / "report.docx"
                source.write_bytes(word)
                subprocess.run(["soffice", f"-env:UserInstallation={(root / 'profile').as_uri()}", "--headless",
                                "--convert-to", "pdf", "--outdir", directory, str(source)],
                               check=True, timeout=65, capture_output=True)
                content = (root / "report.pdf").read_bytes()
        else:
            raise ReportError(503, "Word-to-PDF conversion is not configured. A PDF can still be uploaded for review.")
    except (URLError, OSError, subprocess.SubprocessError) as error:
        raise ReportError(502, "Word-to-PDF conversion failed. Your saved draft is available to retry.") from error
    validate_pdf(content)
    return content
