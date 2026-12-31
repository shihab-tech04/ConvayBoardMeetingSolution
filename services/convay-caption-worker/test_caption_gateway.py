import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from caption_contract import remaining_lease
from caption_gateway import MAX_RESPONSE_BYTES, TrustedGateway
from test_caption_contract import ACK, ACTOR, CTX, TRACK, SEGMENT


class FakeResponse:
    def __init__(self, raw, *, status=200, content_length=None, advance=0, clock=None):
        self.raw = raw
        self.status = status
        self.content_length = content_length
        self.advance = advance
        self.clock = clock
        self.content = self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass

    async def iter_chunked(self, chunk_size):
        if self.clock:
            self.clock[0] += self.advance
        for start in range(0, len(self.raw), chunk_size):
            yield self.raw[start:start+chunk_size]


class FakeHTTP:
    def __init__(self, response):
        self.response = response
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append((url, kwargs))
        return self.response


class GatewayContractTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.clock = [100.0]
        self.clock_patches = [
            patch("caption_gateway.time", SimpleNamespace(monotonic=lambda: self.clock[0])),
            patch("caption_contract.time", SimpleNamespace(monotonic=lambda: self.clock[0])),
            patch.dict(os.environ, {
                "CONVAY_SUPABASE_PROJECT_REF": "a" * 20,
                "CONVAY_CAPTION_WORKER_TOKEN": "x" * 32,
            }),
        ]
        for item in self.clock_patches:
            item.start()
            self.addCleanup(item.stop)

    def gateway(self, payload, *, raw=None, **kwargs):
        response = FakeResponse(json.dumps(payload).encode() if raw is None else raw,
                                clock=self.clock, **kwargs)
        http = FakeHTTP(response)
        return TrustedGateway(http), http

    async def test_lease_anchors_to_request_start_and_scope_is_exact(self):
        gateway, http = self.gateway(ACK | {"leaseSeconds": 4}, advance=2)
        self.assertEqual(await gateway.authorize(CTX, TRACK), 104)
        url, args = http.calls[0]
        self.assertEqual(url, f"https://{'a'*20}.supabase.co/functions/v1/convay-caption-control")
        self.assertFalse(args["allow_redirects"])
        self.assertEqual(args["json"], CTX.body() | TRACK | {"action": "authorize"})
        self.assertEqual(remaining_lease(104, 103, now=102), 1)

    async def test_delayed_or_revoked_lease_is_rejected(self):
        for payload, delay in [
            (ACK | {"leaseSeconds": 2}, 2),
            (ACK | {"leaseSeconds": 2, "allowed": False}, 0),
            (ACK | {"leaseSeconds": 4, "jobId": "different"}, 0),
        ]:
            with self.subTest(payload=payload, delay=delay):
                gateway, _ = self.gateway(payload, advance=delay)
                with self.assertRaises(PermissionError):
                    await gateway.authorize(CTX, TRACK)

    async def test_append_requires_current_persisted_delivery_lease(self):
        gateway, http = self.gateway(ACK | {"leaseSeconds": 4}, advance=1)
        recipients, deadline = await gateway.append_final(CTX, TRACK, SEGMENT, " সভা শুরু ")
        self.assertEqual(recipients, [ACTOR])
        self.assertEqual(deadline, 104)
        self.assertEqual(http.calls[0][1]["json"]["text"], "সভা শুরু")
        self.assertEqual(http.calls[0][1]["json"]["segmentId"], SEGMENT)
        for payload, delay in [
            (ACK, 0),
            (ACK | {"leaseSeconds": 3, "persisted": False}, 0),
            (ACK | {"leaseSeconds": 1}, 1),
            (ACK | {"leaseSeconds": 3, "recipientIdentities": ["all"]}, 0),
        ]:
            gateway, _ = self.gateway(payload, advance=delay)
            with self.assertRaises(PermissionError):
                await gateway.append_final(CTX, TRACK, SEGMENT, "restricted")

    async def test_read_size_limit_applies_even_with_missing_or_false_content_length(self):
        for content_length in (None, 1, MAX_RESPONSE_BYTES + 1):
            gateway, _ = self.gateway({}, raw=b"x" * (MAX_RESPONSE_BYTES + 1),
                                       content_length=content_length)
            with self.assertRaises(PermissionError):
                await gateway.authorize(CTX, TRACK)

    async def test_invalid_response_and_duplicate_fields_fail_closed(self):
        for raw in (b"[]", b"not json", b'{"allowed":false,"allowed":true}', b'\xff'):
            gateway, _ = self.gateway({}, raw=raw)
            with self.assertRaises(PermissionError):
                await gateway.authorize(CTX, TRACK)

    async def test_denied_http_never_authorizes_even_with_valid_receipt(self):
        gateway, _ = self.gateway(ACK | {"leaseSeconds": 4}, status=403)
        with self.assertRaises(PermissionError):
            await gateway.authorize(CTX, TRACK)

    def test_strictest_room_track_or_delivery_expiration_prevents_send(self):
        for deadlines in [(100, 104, 104), (104, 100, 104), (104, 104, 100)]:
            with self.assertRaises(PermissionError):
                remaining_lease(*deadlines, now=100)
        self.assertEqual(remaining_lease(104, 102, 103, now=100), 2)


if __name__ == "__main__":
    unittest.main()
