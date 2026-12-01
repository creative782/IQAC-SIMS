import os

from flask import Flask

from app import application

app = Flask(__name__, static_folder=None)


def vercel_application(environ, start_response):
    if not os.getenv("DATABASE_URL") and environ["PATH_INFO"].startswith("/api/"):
        body = b'{"error":"Connect PostgreSQL and set DATABASE_URL before using the register."}'
        start_response("503 Service Unavailable", [
            ("Content-Type", "application/json"),
            ("Content-Length", str(len(body))),
            ("Cache-Control", "no-store"),
        ])
        return [body]

    # The outer Vercel connection is HTTPS. Always issue secure session cookies.
    environ["wsgi.url_scheme"] = "https"
    return application(environ, start_response)


app.wsgi_app = vercel_application
