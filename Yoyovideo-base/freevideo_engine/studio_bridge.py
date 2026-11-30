"""Studio secondary-development bridge routes exposed inside FreeVideo/ComfyUI."""
from __future__ import annotations

import asyncio
import logging
from aiohttp import web


def register() -> None:
    from server import PromptServer

    routes = PromptServer.instance.routes

    @routes.get("/studio/freevideo/status")
    async def studio_freevideo_status(_request):
        caps = None
        try:
            from . import comfy_capabilities
            caps = comfy_capabilities.current_capabilities() if hasattr(comfy_capabilities, "current_capabilities") else None
        except Exception:
            caps = None
        return web.json_response({
            "ok": True,
            "engine": "freevideo",
            "capabilities": caps,
        })

    @routes.post("/studio/freevideo/release")
    async def studio_freevideo_release(_request):
        released = False
        try:
            from .resident_process import OWNER
            await asyncio.to_thread(OWNER.release_idle, "studio_requested")
            released = True
        except Exception as err:
            logging.warning("[FreeVideo StudioBridge] release_idle fallback: %s", err)
        return web.json_response({"ok": True, "released": released})
