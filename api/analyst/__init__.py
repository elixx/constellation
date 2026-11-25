"""AI analyst: provider registry, Explain mode and the /api/analyst endpoints.

The contract (endpoints, config file, limits, export format) is docs/analyst.md.

Modules:
  errors     AnalystError: an HTTP status, a machine code and a message for the browser
  routes     the two endpoints and the request guard (same rules as POST /api/refresh)
  adapters   provider adapters: Ollama native API and OpenAI-style APIs          (stream A)
  providers  the provider registry loaded from the server's config file          (stream A)
  corpus     the repo docs split into citable sections                           (stream B)
  explain    Explain mode: prompt, JSON reply with one retry, verification       (stream B)
  verifier   checks numbers and citations in an answer against its material     (stream B)
"""
from .errors import AnalystError
from .routes import router

__all__ = ["AnalystError", "router"]
