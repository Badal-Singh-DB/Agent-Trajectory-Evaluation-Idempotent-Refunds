import logging
import re
import socket
import time
from pathlib import Path
from threading import Thread

import httpx
import streamlit as st
import streamlit.components.v1 as components
import uvicorn
from streamlit.errors import StreamlitSecretNotFoundError

from backend.trajectory.api import create_app
from backend.trajectory.evaluate import Settings


ASSETS = Path(__file__).resolve().parent / "frontend" / "streamlit_dist"
LOGGER = logging.getLogger(__name__)


@st.cache_resource
def api_address():
    try:
        api_key = st.secrets.get("NVIDIA_API_KEY")
    except StreamlitSecretNotFoundError:
        api_key = None
    settings = Settings(**({"nvidia_api_key": api_key} if api_key else {}))
    app = create_app(settings, serve_frontend=False)
    listener = socket.socket()
    try:
        listener.bind(("127.0.0.1", 0))
    except OSError:
        listener.close()
        raise
    address = f"http://127.0.0.1:{listener.getsockname()[1]}"
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    worker = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    worker.start()
    deadline = time.monotonic() + 30
    while worker.is_alive() and time.monotonic() < deadline:
        if server.started:
            return address
        time.sleep(0.05)
    server.should_exit = True
    listener.close()
    raise RuntimeError("The Trajectory API did not start.")


def respond(request):
    method = request.get("method")
    path = request.get("path")
    body = request.get("body")
    if not isinstance(path, str):
        return 400, {"detail": "Invalid API path."}
    if method == "GET":
        allowed = re.fullmatch(r"/(?:health|orders|requests|evaluations(?:/[0-9a-f-]{36})?)", path)
    else:
        allowed = method == "POST" and path in {"/requests", "/evaluations"}
    if not allowed or (body is not None and (not isinstance(body, str) or len(body) > 8192)):
        return 400, {"detail": "Invalid API request."}
    try:
        address = api_address()
        response = httpx.request(
            method, address + "/api" + path,
            content=body, headers={"Content-Type": "application/json"},
            timeout=httpx.Timeout(180, connect=3), trust_env=False,
        )
        if response.status_code >= 500 and not response.headers.get("content-type", "").startswith("application/json"):
            return response.status_code, {"detail": "The Trajectory API encountered an error."}
        return response.status_code, response.json()
    except (OSError, RuntimeError, ValueError, httpx.RequestError):
        LOGGER.exception("Trajectory API request failed")
        return 503, {"detail": "The Trajectory API is unavailable. Try again."}


def handle_request():
    request = st.session_state.get("trajectory_workspace")
    if isinstance(request, dict) and isinstance(request.get("id"), str):
        status, payload = respond(request)
        st.session_state.trajectory_reply = {
            "id": request["id"], "status": status, "payload": payload,
        }


st.set_page_config(page_title="Trajectory · Support agent lab", layout="wide")
if not (ASSETS / "index.html").is_file():
    st.error("The React bundle is missing. Run npm --prefix frontend run build:streamlit.")
    st.stop()

st.html("""
<style>
.stMainBlockContainer { max-width: none; padding: 0; }
.stAppHeader { display: none; }
iframe[title$=".trajectory_workspace"] { display: block; height: 100dvh !important; }
</style>
""")
workspace = components.declare_component("trajectory_workspace", path=str(ASSETS))
workspace(
    reply=st.session_state.get("trajectory_reply"),
    key="trajectory_workspace",
    on_change=handle_request,
)
