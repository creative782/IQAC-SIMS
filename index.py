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
    if environ["PATH_INFO"].startswith("/api/programme-report/"):
        from vercel.headers import HeadersContext

        # Vercel forwards OIDC as a request header. Keep it scoped to this
        # response, including lazy streaming of a private report.
        oidc = environ.get("HTTP_X_VERCEL_OIDC_TOKEN") if os.getenv("VERCEL") else None
        context = HeadersContext({"x-vercel-oidc-token": oidc} if oidc else None)

        def report_response():
            with context.use():
                response = application(environ, start_response)
                try:
                    yield from response
                finally:
                    if hasattr(response, "close"):
                        response.close()

        return report_response()
    return application(environ, start_response)


app.wsgi_app = vercel_application
