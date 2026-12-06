"""LLM helpers (Emergent universal key → OpenAI model from LLM_MODEL). Every caller keeps a rule-based fallback,
and nothing written here is sent or applied without a person approving it."""

import asyncio
import json
import logging
import os
import re
from collections.abc import AsyncIterator

from emergentintegrations.llm.chat import LlmChat, StreamDone, TextDelta, UserMessage

from lib.util import new_id

logger = logging.getLogger("ai")
TIMEOUT = 75


def model_name() -> str:
    return os.environ.get("LLM_MODEL") or "gpt-6-luna"


def enabled() -> bool:
    return bool(os.environ.get("EMERGENT_LLM_KEY"))


def _chat(system: str, history: list[dict] | None = None) -> LlmChat:
    key = os.environ.get("EMERGENT_LLM_KEY")
    if not key:
        raise RuntimeError("AI is not configured")
    return LlmChat(api_key=key, session_id=new_id(), system_message=system,
                   initial_messages=history or None).with_model("openai", model_name())


def _json(text: str) -> dict:
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    m = re.search(r"\{.*\}", text, flags=re.S)
    return json.loads(m.group(0) if m else text)


async def complete_json(system: str, prompt: str) -> dict:
    """One structured (non-streamed) answer, parsed as a JSON object."""
    reply = await asyncio.wait_for(_chat(system).send_message(UserMessage(text=prompt)), TIMEOUT)
    return _json(reply)


async def stream(system: str, prompt: str, history: list[dict] | None = None) -> AsyncIterator[str]:
    chat = _chat(system, history)
    async with asyncio.timeout(TIMEOUT):
        async for ev in chat.stream_message(UserMessage(text=prompt)):
            if isinstance(ev, TextDelta) and ev.content:
                yield ev.content
            elif isinstance(ev, StreamDone):
                break


def dumps(obj) -> str:
    return json.dumps(obj, default=str, ensure_ascii=False)


GROUNDING = ("You work inside DataSentience, a data-center operations platform whose telemetry is SYNTHETIC demo data. "
             "Use ONLY the facts in the JSON context you are given. Never invent readings, numbers, equipment tags, incidents, "
             "vendors or dates. Confidence percentages come from the rule-based analysis engine; quote them, never change them. "
             "You never take actions: every recommendation, work order and email still needs a person to approve it.")
