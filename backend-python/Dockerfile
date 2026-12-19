FROM python:3.11-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY main.py .
COPY rag ./rag

# Pre-download the Chroma embedding model during build. Without this the first
# signal request downloads ~80 MB at runtime, which exceeds the Java gateway
# read timeout and can corrupt the cache when requests race.
RUN python -c "from rag.vector_store import store_articles, query_relevant_news; store_articles('warmup', [{'text': 'warmup article', 'title': 'warmup', 'published': ''}]); query_relevant_news('warmup', 'warmup', n_results=1)"

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
