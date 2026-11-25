"""Errors the analyst endpoints turn into JSON responses: {"detail": message, "code": code}."""


class AnalystError(Exception):
    """An error for the browser. `code` is one of the codes in docs/analyst.md ("Errors"); `detail` is a
    short plain-English message. Never put a URL, an API key, an env var's value or a raw provider
    response in `detail`."""

    def __init__(self, status, code, detail):
        super().__init__(detail)
        self.status = status
        self.code = code
        self.detail = detail
