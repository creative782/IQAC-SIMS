"""Upload approved report copies to a programme's Google Drive folder."""
import json
import os
import re
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen


DRIVE = "https://www.googleapis.com/drive/v3/files"
UPLOAD = "https://www.googleapis.com/upload/drive/v3/files"
CREDENTIALS = ("IQAC_DRIVE_CLIENT_ID", "IQAC_DRIVE_CLIENT_SECRET", "IQAC_DRIVE_REFRESH_TOKEN")
IDENTIFIER = re.compile(r"[A-Za-z0-9_-]+")


class DriveError(Exception):
    pass


def connected():
    return all(os.getenv(key, "").strip() for key in CREDENTIALS)


def folder_id(link):
    if not link:
        return None
    url = urlsplit(link)
    if url.scheme != "https" or url.netloc.lower() != "drive.google.com":
        return None
    match = re.fullmatch(r"/drive/(?:u/\d+/)?folders/([A-Za-z0-9_-]+)/?", url.path)
    return match[1] if match else None


def access_token():
    client_id, client_secret, refresh_token = (os.getenv(key, "").strip() for key in CREDENTIALS)
    body = urlencode({"client_id": client_id, "client_secret": client_secret, "refresh_token": refresh_token,
                      "grant_type": "refresh_token"}).encode()
    try:
        with urlopen(Request("https://oauth2.googleapis.com/token", data=body), timeout=12) as response:
            token = json.load(response).get("access_token")
            if not isinstance(token, str) or not token:
                raise ValueError("Missing access token")
            return token
    except HTTPError as error:
        if error.code in {400, 401, 403}:
            raise DriveError("Google Drive authorization failed. Check the Drive connection in Vercel.") from None
        raise DriveError("Google Drive could not connect. Try uploading again.") from None
    except (URLError, TimeoutError, ValueError) as error:
        raise DriveError("Google Drive could not connect. Try uploading again.") from error


def drive_request(url, token, *, method="GET", data=None, headers=None, conflict=False):
    try:
        request = Request(url, data=data, method=method, headers={"Authorization": f"Bearer {token}", **(headers or {})})
        with urlopen(request, timeout=25) as response:
            raw = response.read()
            return (json.loads(raw) if raw else {}), response.headers
    except HTTPError as error:
        if error.code == 409 and conflict:
            return None, {}
        if error.code in {403, 404}:
            raise DriveError("Google Drive denied access. Check the linked folder and the connected account’s permissions.") from None
        raise DriveError("Google Drive could not finish the upload. Try again.") from None
    except (URLError, TimeoutError, ValueError) as error:
        raise DriveError("Google Drive could not finish the upload. Try again.") from error


def check_folder(token, folder):
    query = urlencode({"supportsAllDrives": "true", "fields": "mimeType,trashed,capabilities(canAddChildren)"})
    info, _ = drive_request(f"{DRIVE}/{folder}?{query}", token)
    if (info.get("mimeType") != "application/vnd.google-apps.folder" or info.get("trashed")
            or not info.get("capabilities", {}).get("canAddChildren")):
        raise DriveError("The connected Google account needs permission to add files to this Drive folder.")


def reserve_ids(token, kinds):
    result, _ = drive_request(f"{DRIVE}/generateIds?count={len(kinds)}&space=drive", token)
    ids = result.get("ids", [])
    if len(ids) != len(kinds) or any(not isinstance(ident, str) or not IDENTIFIER.fullmatch(ident) for ident in ids):
        raise DriveError("Google Drive did not assign file IDs. Try uploading again.")
    return dict(zip(kinds, ids))


def upload(token, folder, ident, name, mime, content):
    metadata = json.dumps({"id": ident, "name": name, "mimeType": mime, "parents": [folder]}).encode()
    result, headers = drive_request(f"{UPLOAD}?uploadType=resumable&supportsAllDrives=true&fields=id", token,
                                    method="POST", data=metadata, conflict=True,
                                    headers={"Content-Type": "application/json; charset=UTF-8",
                                             "X-Upload-Content-Type": mime, "X-Upload-Content-Length": str(len(content))})
    if result is not None:
        location = headers.get("Location", "")
        session = urlsplit(location)
        if (session.scheme != "https" or session.netloc != "www.googleapis.com"
                or session.path != "/upload/drive/v3/files" or not parse_qs(session.query).get("upload_id")):
            raise DriveError("Google Drive did not return a valid upload session. Try again.")
        result, _ = drive_request(location, token, method="PUT", data=content, conflict=True,
                                  headers={"Content-Type": mime})
        if result is not None and result.get("id") == ident:
            return
    # A retry can encounter a file that was already created on an earlier attempt.
    query = urlencode({"supportsAllDrives": "true", "fields": "id,parents,trashed"})
    existing, _ = drive_request(f"{DRIVE}/{ident}?{query}", token)
    if existing.get("id") != ident or folder not in existing.get("parents", []) or existing.get("trashed"):
        raise DriveError("The Drive copy could not be verified in the linked folder.")
