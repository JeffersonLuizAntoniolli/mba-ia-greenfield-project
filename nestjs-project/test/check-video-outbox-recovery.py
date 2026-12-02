"""Run from nestjs-project with Compose running and the API built (npm run build)."""
import json
import subprocess
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from urllib.request import Request, urlopen


def docker(*args, script=None):
    return subprocess.check_output(
        ["docker", *args], text=True, input=script, timeout=90
    ).strip()


def eventually(check, seconds=40):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            result = check()
            if result:
                return result
        except (OSError, subprocess.CalledProcessError):
            pass
        time.sleep(0.3)
    raise AssertionError("Timed out waiting for the test service or outbox")


def main():
    suffix = uuid.uuid4().hex[:12]
    database = "si034_" + suffix
    redis = "si034-redis-" + suffix
    api = "si034-api-" + suffix
    db_cmd = ["compose", "exec", "-T", "db"]
    auth = ["-U", "streamtube"]
    sql = [*db_cmd, "psql", *auth, "-d", database, "-At", "-v", "ON_ERROR_STOP=1", "-c"]
    net = docker("inspect", "-f", "{{range $n,$v := .NetworkSettings.Networks}}{{$n}}{{end}}",
                 docker("compose", "ps", "-q", "nestjs-api"))
    with ExitStack() as cleanup:
        docker(*db_cmd, "createdb", *auth, database)
        cleanup.callback(docker, *db_cmd, "dropdb", *auth, database)
        docker("compose", "exec", "-T", "-e", "DB_NAME=" + database, "nestjs-api", "npm", "run", "migration:run")
        docker("run", "-d", "--name", redis, "--network", net, "redis:7.4-alpine",
               "redis-server", "--appendonly", "yes", "--maxmemory-policy", "noeviction")
        cleanup.callback(docker, "rm", "-f", "-v", redis)
        docker("compose", "run", "--no-deps", "-d", "--name", api, "-p", "127.0.0.1::3000",
               "-e", "DB_NAME=" + database, "-e", "REDIS_HOST=" + redis, "nestjs-api", "node", "dist/main.js")
        cleanup.callback(docker, "rm", "-f", api)
        base = "http://" + docker("port", api, "3000/tcp")
        def ready():
            with urlopen(base + "/", timeout=2) as response:
                return response.status == 200
        eventually(ready)
        owner = str(uuid.uuid4())
        docker(*sql, f"INSERT INTO users(id,email,password) VALUES ('{owner}','{owner}@test.local','fixture'); "
                     f"INSERT INTO channels(name,nickname,user_id) VALUES ('{owner}','{owner}','{owner}')")
        token = docker("exec", "-i", api, "node", "-", owner, script="""
require('dotenv/config');
console.log(require('jsonwebtoken').sign({sub:process.argv[2]},process.env.JWT_SECRET,{expiresIn:'5m'}));
""")
        def post(path, body):
            req = Request(base + path, data=json.dumps(body).encode(), headers={
                "Content-Type":"application/json", "Authorization":"Bearer " + token, "Idempotency-Key":suffix})
            with urlopen(req, timeout=10) as response:
                return response.status, json.load(response)
        content = b"StreamTube SI-03.4"
        code, draft = post("/videos/uploads", {"title":"Recovery", "sizeBytes":len(content), "contentType":"video/mp4"})
        assert code == 201
        key, upload_id = docker(*sql, "SELECT object_key, storage_upload_id FROM video_uploads").split("|")
        cleanup.callback(docker, "exec", "-i", api, "node", "-", key, upload_id, script="""
const {VideoStorage}=require('./dist/videos/video-storage');
const {MultipartStorage}=require('./dist/videos/uploads/multipart-storage');
const {ConfigService}=require('@nestjs/config');
(async()=>{const s=new VideoStorage(new ConfigService());const m=new MultipartStorage(s);
try{await m.abort(process.argv[2],process.argv[3]);await m.removeObject(process.argv[2]);}finally{s.onModuleDestroy()}})();
""")
        path = "/videos/" + draft["id"] + "/upload/"
        _, signed = post(path + "parts", {"partNumbers":[1]})
        with urlopen(Request(signed["parts"][0]["url"], method="PUT", data=content), timeout=10) as response:
            etag = response.headers["ETag"]
        body = {"parts":[{"partNumber":1, "etag":etag}]}
        docker("stop", redis)
        with ThreadPoolExecutor(max_workers=2) as pool:
            replies = list(pool.map(lambda _: post(path + "complete", body), range(2)))
        assert replies[0] == replies[1] and replies[0][0] == 202
        assert docker(*sql, "SELECT status FROM videos") == "PROCESSING"
        assert docker(*sql, "SELECT count(*) FROM video_outbox") == "1"
        eventually(lambda: docker(*sql, "SELECT count(*) FROM video_outbox WHERE attempts>0 AND sent_at IS NULL") == "1")
        print("Redis stopped: HTTP 202 twice, one PROCESSING video and one pending outbox event.")
        docker("start", redis)
        event = eventually(lambda: docker(*sql, "SELECT id FROM video_outbox WHERE sent_at IS NOT NULL"))
        jobs = docker("exec", redis, "redis-cli", "--raw", "LRANGE", "bull:video-processing:wait", "0", "-1")
        assert jobs.splitlines() == [event]
        data = json.loads(docker("exec", redis, "redis-cli", "--raw", "HGET", "bull:video-processing:" + event, "data"))
        assert data == {"version":1, "eventId":event, "videoId":docker(*sql,"SELECT id FROM videos")}
        print("Redis restarted: outbox acknowledged, exactly one waiting job with the original event ID.")


if __name__ == "__main__":
    main()
