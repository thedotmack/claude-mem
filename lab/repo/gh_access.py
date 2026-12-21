"""GitHub App user authorization. No application secrets or Git credentials."""

import hashlib, json, os, re, time, urllib.request, urllib.parse, urllib.error
from contextlib import contextmanager
from threading import Lock


class Problem(Exception):
    pass


class Revoked(Problem):
    pass


class Missing(Problem):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request(url, token=None, fields=None):
    headers = {
        "Accept": "application/json",
        "User-Agent": "Claude-Mem-Repository-Pilot",
    }
    if token:
        headers["Authorization"] = "Bearer " + token
    data = urllib.parse.urlencode(fields).encode() if fields else None
    req = urllib.request.Request(url, data=data, headers=headers)
    return urllib.request.build_opener(NoRedirect()).open(req, timeout=30)


def oauth(endpoint, fields):
    with request("https://github.com/login/" + endpoint, fields=fields) as res:
        return json.load(res)


def device(client):
    info = oauth("device/code", {"client_id": client})
    if info.get("error"):
        raise Problem(
            "GitHub refused device login. Check app configuration and device flow."
        )
    print(
        "Open https://github.com/login/device and enter", info["user_code"], flush=True
    )
    end = time.monotonic() + info["expires_in"]
    interval = max(5, info.get("interval", 5))
    while time.monotonic() + interval < end:
        time.sleep(interval)
        result = oauth(
            "oauth/access_token",
            dict(
                client_id=client,
                device_code=info["device_code"],
                grant_type="urn:ietf:params:oauth:grant-type:device_code",
            ),
        )
        error = result.get("error")
        if not error:
            return result
        if error == "slow_down":
            interval += 5
        elif error != "authorization_pending":
            raise Problem("Device login declined or expired.")
    raise Problem("Device login timed out.")


class Vault:
    def __init__(self, home):
        self.account = hashlib.sha256(os.fsencode(home.resolve())).hexdigest()
        self.service = "Claude-Mem Repository Pilot"

    def keychain(self):
        from keyring.backends.macOS import Keyring

        return Keyring()

    def read(self):
        data = self.keychain().get_password(self.service, self.account)
        if not data:
            raise Problem("Connect GitHub first.")
        return json.loads(data)

    def write(self, record):
        self.keychain().set_password(self.service, self.account, json.dumps(record))

    def clear(self):
        key = self.keychain()
        if key.get_password(self.service, self.account) is not None:
            key.delete_password(self.service, self.account)


class Github:
    def __init__(self, client, record, save):
        self.client = client
        self.record = record
        self.save = save
        self.refresh_lock = Lock()

    def rotate(self, response):
        if not response.get("access_token") or response.get("scope"):
            raise Problem("Expected a GitHub App user grant.")
        self.record = {
            "token": response["access_token"],
            "refresh": response.get("refresh_token"),
            "until": time.time() + response.get("expires_in", 28800),
        }
        self.save(self.record)

    def renew(self):
        key = self.record.get("refresh")
        if not key:
            raise Revoked("GitHub authorization expired. Reconnect.")
        result = oauth(
            "oauth/access_token",
            dict(client_id=self.client, grant_type="refresh_token", refresh_token=key),
        )
        if result.get("error") in (
            "bad_refresh_token",
            "invalid_grant",
            "expired_token",
        ):
            raise Revoked("GitHub authorization revoked or expired.")
        self.rotate(result)

    def current(self, rejected=None):
        # Workers share a rotating grant. A late 401 for the previous record
        # must not consume the replacement. Keep downloads outside the lock.
        with self.refresh_lock:
            if self.record is rejected or (
                rejected is None and self.record["until"] < time.time() + 60
            ):
                self.renew()
            return self.record

    def open(self, path):
        record = self.current()
        for attempt in range(2):
            try:
                return request("https://api.github.com" + path, record["token"])
            except urllib.error.HTTPError as e:
                if e.code == 401:
                    e.close()
                    if attempt:
                        raise Revoked("GitHub authorization lost.") from None
                    record = self.current(rejected=record)
                elif e.code == 404:
                    raise Missing("Resource unavailable.") from None
                elif e.code in (403, 429):
                    raise Problem(
                        "GitHub access restricted or rate limited. Remote results suspended. Retry later."
                    ) from None
                else:
                    raise

    def get(self, path):
        with self.open(path) as res:
            return json.load(res)

    def pages(self, path, key):
        page = 1
        while True:
            obj = self.get(f"{path}?per_page=100&page={page}")
            rows = obj[key]
            yield from rows
            if page * 100 >= obj.get("total_count", page * 100 + 1) or len(rows) < 100:
                return
            page += 1

    def catalog(self):
        out = {}
        for inst in self.pages("/user/installations", "installations"):
            if inst.get("suspended_at"):
                continue
            perm = inst["permissions"]
            if perm.get("contents") != "read" or any(
                k not in ("metadata", "contents") or v != "read"
                for k, v in perm.items()
            ):
                raise Problem(
                    "The repository app must request only read access to Contents and Metadata."
                )
            for repo in self.pages(
                f"/user/installations/{int(inst['id'])}/repositories", "repositories"
            ):
                if repo.get("disabled") or not repo.get("permissions", {}).get(
                    "pull", True
                ):
                    continue
                if not re.fullmatch(
                    r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", repo["full_name"]
                ):
                    continue
                out[str(int(repo["id"]))] = repo
        return out

    @contextmanager
    def archive(self, repo, sha):
        # Never forward authorization to the redirect target.
        try:
            response = self.open(f"/repos/{repo['full_name']}/tarball/{sha}")
        except urllib.error.HTTPError as exc:
            url = exc.headers.get("Location", "")
            if exc.code != 302 or urllib.parse.urlsplit(url)[:2] != (
                "https",
                "codeload.github.com",
            ):
                raise Problem("Unexpected archive response.") from None
            response = request(url)
        with response:
            yield response
