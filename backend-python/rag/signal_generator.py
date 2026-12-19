from groq import Groq
import os

from dotenv import load_dotenv
load_dotenv()

client = Groq(api_key=os.environ.get("GROQ_API_KEY"))

GROQ_MODEL = os.environ.get("GROQ_MODEL", "openai/gpt-oss-20b")

VALID_SIGNALS = {"BUY", "SELL", "HOLD"}


class SignalGenerationError(Exception):
    """Raised when signal generation fails and cannot be recovered.

    Carries an HTTP status code so the API layer can return a structured,
    non-fabricated error instead of a generic failure.
    """

    def __init__(self, message: str, status_code: int = 503):
        super().__init__(message)
        self.status_code = status_code


def _classify_groq_error(exc: Exception) -> tuple[str, int]:
    """Map a Groq client failure to a safe message and HTTP status.

    The message never includes credentials, headers, or raw provider payloads.
    """
    name = type(exc).__name__
    status = getattr(exc, "status_code", None)

    if name in {"APITimeoutError", "TimeoutError", "ReadTimeout", "ConnectTimeout"}:
        return ("AI signal service timed out", 504)
    if status in (401, 403) or name in {"AuthenticationError", "PermissionDeniedError"}:
        return ("AI signal service rejected the API credentials", 503)
    if status == 404 or name == "NotFoundError":
        return ("AI signal service model is unavailable", 503)
    if status == 429 or name == "RateLimitError":
        return ("AI signal service rate limit exceeded", 429)
    if isinstance(status, int) and 500 <= status < 600:
        return ("AI signal service is currently unavailable", 502)
    if name in {"APIConnectionError", "ConnectError", "ConnectionError"}:
        return ("AI signal service is unreachable", 502)
    return ("AI signal service returned an unexpected error", 502)


def generate_signal(symbol: str, current_price: float, news_chunks: list[str]) -> dict:
    if not news_chunks:
        news_text = "No recent news available."
    else:
        news_text = "\n".join(f"- {chunk}" for chunk in news_chunks)

    prompt = f"""You are a financial analyst AI. Analyze the following data and provide a trading signal.

Symbol: {symbol}
Current Price: ${current_price}

Recent News:
{news_text}

Based on this information, provide:
1. Signal: BUY, SELL, or HOLD
2. Confidence: HIGH, MEDIUM, or LOW
3. Reasoning: 2-3 sentences explaining your decision

Respond in this exact format:
SIGNAL: <BUY/SELL/HOLD>
CONFIDENCE: <HIGH/MEDIUM/LOW>
REASONING: <your reasoning>"""

    try:
        response = client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[{"role": "user", "content": prompt}],
            max_tokens=1024,
            temperature=0.3
        )
    except Exception as exc:
        message, status_code = _classify_groq_error(exc)
        # Keep the original exception chained for server-side logs only.
        raise SignalGenerationError(message, status_code) from exc

    content = response.choices[0].message.content if response.choices else None
    if not content or not content.strip():
        finish_reason = getattr(response.choices[0], "finish_reason", None) if response.choices else None
        raise SignalGenerationError(
            f"AI signal service returned an empty response (finish_reason={finish_reason})",
            502,
        )

    raw = content.strip()

    signal = None
    confidence = "LOW"
    reasoning = raw

    for line in raw.split("\n"):
        if line.startswith("SIGNAL:"):
            signal = line.replace("SIGNAL:", "").strip().upper()
        elif line.startswith("CONFIDENCE:"):
            confidence = line.replace("CONFIDENCE:", "").strip().upper()
        elif line.startswith("REASONING:"):
            reasoning = line.replace("REASONING:", "").strip()

    if signal not in VALID_SIGNALS:
        # Never invent a signal when the model ignores the response schema.
        raise SignalGenerationError("AI signal response could not be parsed", 502)

    return {
        "symbol": symbol,
        "signal": signal,
        "confidence": confidence,
        "reasoning": reasoning,
        "price": current_price
    }