import base64
import unittest
from unittest.mock import patch

import httpx

from app import rag_store
from app.config import settings


def _client_returning(body: bytes, status: int = 200):
    def handler(request):
        return httpx.Response(status, content=body)

    return lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler))


class FetchBytesTests(unittest.IsolatedAsyncioTestCase):
    async def test_rejects_metadata_endpoint_and_other_hosts(self):
        for url in (
            "http://169.254.169.254/latest/meta-data/",
            "https://169.254.169.254/latest/meta-data/",
            "https://evil.example.com/file.pdf",
            "https://ik.imagekit.io.evil.example.com/file.pdf",
            "http://ik.imagekit.io/file.pdf",
            "data:application/pdf;base64,QUJD",
            "file:///etc/passwd",
        ):
            with self.subTest(url=url), self.assertRaises(ValueError):
                await rag_store._fetch_bytes(url, None)

    async def test_downloads_from_allowlisted_https_host(self):
        with patch.object(rag_store, "_http_client", _client_returning(b"hello")):
            self.assertEqual(await rag_store._fetch_bytes("https://ik.imagekit.io/x/a.pdf?ik-s=1", None), b"hello")

    async def test_stops_above_size_cap(self):
        with (
            patch.object(settings, "max_ingest_bytes", 4),
            patch.object(rag_store, "_http_client", _client_returning(b"too large")),
        ):
            with self.assertRaisesRegex(ValueError, "MAX_INGEST_BYTES"):
                await rag_store._fetch_bytes("https://ik.imagekit.io/x/a.pdf", None)
        with patch.object(settings, "max_ingest_bytes", 4):
            with self.assertRaisesRegex(ValueError, "MAX_INGEST_BYTES"):
                await rag_store._fetch_bytes(None, base64.b64encode(b"too large").decode())

    async def test_redirects_are_not_followed(self):
        with patch.object(rag_store, "_http_client", _client_returning(b"", status=302)):
            with self.assertRaises(httpx.HTTPStatusError):
                await rag_store._fetch_bytes("https://ik.imagekit.io/x/a.pdf", None)


if __name__ == "__main__":
    unittest.main()
