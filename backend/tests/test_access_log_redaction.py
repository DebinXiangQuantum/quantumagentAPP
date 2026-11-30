"""访问日志脱敏：SSE 查询参数中的会话令牌不得写入日志。"""

import logging

from qap.main import _AccessLogRedactionFilter, redact_access_log_message


def test_redacts_api_key_and_token_query_parameters() -> None:
    message = (
        'GET /api/v1/events?api_key=secret-token HTTP/1.1 '
        'GET /api/v1/x?token=other-secret&after=2'
    )
    redacted = redact_access_log_message(message)
    assert "secret-token" not in redacted
    assert "other-secret" not in redacted
    assert "api_key=[REDACTED]" in redacted
    assert "token=[REDACTED]&after=2" in redacted


def test_non_secret_query_unchanged() -> None:
    message = "GET /api/v1/conversations/c-1/stream?after=42 HTTP/1.1"
    assert redact_access_log_message(message) == message


def test_uvicorn_access_args_keep_shape_and_redact_path() -> None:
    record = logging.LogRecord(
        name="uvicorn.access",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg='%s - "%s %s HTTP/%s" %d',
        args=("127.0.0.1:1", "GET", "/api/v1/events?api_key=secret", "1.1", 200),
        exc_info=None,
    )
    assert _AccessLogRedactionFilter().filter(record) is True
    assert isinstance(record.args, tuple) and len(record.args) == 5
    assert record.args[2] == "/api/v1/events?api_key=[REDACTED]"
