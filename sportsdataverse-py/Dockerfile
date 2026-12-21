FROM python:3.12-slim

WORKDIR /app
COPY src ./src
COPY fallback_server.py ./fallback_server.py

ENV PYTHONUNBUFFERED=1 \
    PORT=8080 \
    SQLITE_PATH=/data/sportsdataverse.sqlite \
    COLLECT_INTERVAL_SECONDS=300 \
    ESPN_LEAGUES=basketball/nba,basketball/wnba,basketball/mens-college-basketball,football/nfl,football/college-football,hockey/nhl,baseball/mlb,soccer/eng.1,soccer/uefa.champions \
    ESPN_MAX_LEAGUES_PER_RUN=3 \
    MODELING_DATA_LIMIT=500

EXPOSE 8080

CMD ["python", "fallback_server.py"]
