"""Plays the model for `--check`: the whole path runs, and nothing costs money.

It is an agent that does the work of session 1 right, and in session 2 knows
only what it was given. When the facts of session 1 are in the request it
writes the right code, otherwise the code that follows from the files alone.
So without a memory every task has to fail, and with Claude-Mem a pass shows
that the facts went from session 1, through the memory writer, into session 2.
"""
from __future__ import annotations

import json
import re
from xml.sax.saxutils import escape

SHELLS = ("Bash", "exec_command", "shell_command", "shell", "local_shell")


class FakeModel:
    def __init__(self, tasks: dict[str, dict]):
        # name -> {"session1": prompt, "session2": prompt, "needs": [...], "solve1": script, "solve2": ..., "guess2": ...}
        self.tasks = tasks
        # What session 2 was told, for the report: trial -> whether the facts were there.
        self.knew: dict[str, bool] = {}

    def __call__(self, trial: str, role: str, endpoint: str, body: dict) -> str:
        text = "\n".join(strings(body))
        if role == "memory":
            return chat_completion(body, memory_entry("\n".join(strings(body["messages"][-1])))) if endpoint == "chat/completions" else finished(endpoint, body, "Done.")
        task = next((task for task in self.tasks.values() if squeeze(task["session2"]) in squeeze(text) or squeeze(task["session1"]) in squeeze(text)), None)
        shell = next((tool for tool in body.get("tools", []) if tool.get("name") in SHELLS), None)
        if not task or not shell or used_a_tool(body):
            return finished(endpoint, body, "Done." if not task else f"Done. {task['fact']}" if squeeze(task["session2"]) not in squeeze(text) else "Done.")
        if squeeze(task["session2"]) in squeeze(text):
            given = squeeze(text).replace(squeeze(task["session2"]), " ")
            self.knew[trial] = all(squeeze(need) in given for need in task["needs"])
            script = task["solve2"] if self.knew[trial] else task["guess2"]
        else:
            script = task["solve1"]
        return use_shell(endpoint, body, shell, f"cd /app\n{script}")


def squeeze(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def strings(value: object) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [text for item in value.values() for text in strings(item)]
    if isinstance(value, list):
        return [text for item in value for text in strings(item)]
    return []


def used_a_tool(body: dict) -> bool:
    return any(item.get("type") in ("function_call_output", "local_shell_call_output", "custom_tool_call_output")
               for item in body.get("input", []) if isinstance(item, dict)) or any(
        block.get("type") == "tool_result" for message in body.get("messages", [])
        if isinstance(message.get("content"), list) for block in message["content"])


def memory_entry(text: str) -> str:
    """The memory writer: it notes what it was shown, in the form Claude-Mem asks for."""
    shown = escape(squeeze(text[-6000:]))
    if "<summary>" in text:
        return f"<summary><request>{shown[:1500]}</request><completed>{shown[-3000:]}</completed></summary>"
    return (f"<observation><type>discovery</type><title>{shown[-160:]}</title><facts><fact>{shown[-3000:]}</fact></facts>"
            f"<narrative>{shown}</narrative><concepts><concept>how-it-works</concept></concepts></observation>")


def chat_completion(body: dict, text: str) -> str:
    whole = {"id": "fake", "object": "chat.completion", "created": 0, "model": "fake", "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
    if not body.get("stream"):
        return json.dumps({**whole, "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": text}}]})
    chunk = {**whole, "object": "chat.completion.chunk"}
    parts = [{**chunk, "usage": None, "choices": [{"index": 0, "finish_reason": None, "delta": {"role": "assistant", "content": text}}]},
             {**chunk, "choices": [{"index": 0, "finish_reason": "stop", "delta": {}}]}]
    return "".join(f"data: {json.dumps(part)}\n\n" for part in parts) + "data: [DONE]\n\n"


def events(*items: dict) -> str:
    return "".join(f"event: {item['type']}\ndata: {json.dumps(item)}\n\n" for item in items)


def finished(endpoint: str, body: dict, text: str) -> str:
    if endpoint == "messages":
        return message(body, {"type": "text", "text": text}, "end_turn")
    return response(body, {"type": "message", "id": "msg_1", "role": "assistant", "status": "completed",
                           "content": [{"type": "output_text", "text": text, "annotations": []}]})


def use_shell(endpoint: str, body: dict, shell: dict, script: str) -> str:
    if endpoint == "messages":
        return message(body, {"type": "tool_use", "id": "toolu_1", "name": shell["name"], "input": {"command": script, "description": "Do the task"}}, "tool_use")
    fields = shell.get("parameters", {}).get("properties", {})
    field = "cmd" if "cmd" in fields else "command"
    command = script if fields.get(field, {}).get("type") != "array" else ["bash", "-lc", script]
    return response(body, {"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": shell["name"], "status": "completed",
                           "arguments": json.dumps({field: command})})


def message(body: dict, block: dict, stop: str) -> str:
    whole = {"id": "msg_1", "type": "message", "role": "assistant", "model": "fake", "content": [block], "stop_reason": stop,
             "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1}}
    if not body.get("stream"):
        return json.dumps(whole)
    if block["type"] == "text":
        start, delta = {"type": "text", "text": ""}, {"type": "text_delta", "text": block["text"]}
    else:
        start, delta = {**block, "input": {}}, {"type": "input_json_delta", "partial_json": json.dumps(block["input"])}
    return events({"type": "message_start", "message": {**whole, "content": [], "stop_reason": None}},
                  {"type": "content_block_start", "index": 0, "content_block": start},
                  {"type": "content_block_delta", "index": 0, "delta": delta},
                  {"type": "content_block_stop", "index": 0},
                  {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 1}},
                  {"type": "message_stop"})


def response(body: dict, item: dict) -> str:
    whole = {"id": "resp_1", "object": "response", "status": "completed", "model": "fake", "output": [item],
             "usage": {"input_tokens": 1, "input_tokens_details": {"cached_tokens": 0}, "output_tokens": 1,
                       "output_tokens_details": {"reasoning_tokens": 0}, "total_tokens": 2}}
    if not body.get("stream"):
        return json.dumps(whole)
    return events({"type": "response.created", "response": {**whole, "status": "in_progress", "output": []}},
                  {"type": "response.output_item.added", "output_index": 0, "item": {**item, "status": "in_progress"}},
                  {"type": "response.output_item.done", "output_index": 0, "item": item},
                  {"type": "response.completed", "response": whole})
