import argparse
import getpass
import json
import os
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


FIRST_NAMES = ("Александр", "Иван", "Максим", "Дмитрий", "Артём", "Никита", "Михаил")
LAST_NAMES = ("Иванов", "Смирнов", "Петров", "Кузнецов", "Попов", "Волков", "Соколов")
COUNTRIES = ("Россия", "Беларусь", "Китай")


def request(base_url, path, data, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    body = json.dumps(data, ensure_ascii=False).encode("utf-8")
    req = Request(base_url + path, data=body, headers=headers, method="POST")
    with urlopen(req, timeout=15) as response:
        return json.load(response)


def student_data(student_id, index):
    first_name = FIRST_NAMES[index % len(FIRST_NAMES)]
    last_name = LAST_NAMES[(index // len(FIRST_NAMES)) % len(LAST_NAMES)]
    return {
        "id": student_id,
        "name": f"{first_name} {last_name}",
        "group": f"P{3200 + index % 100:04d}",
        "dormitory": 1 + index % 10,
        "room": 100 + index % 450,
        "country": COUNTRIES[index % len(COUNTRIES)],
    }


def main():
    parser = argparse.ArgumentParser(description="Добавляет тестовых студентов через REST API.")
    parser.add_argument("--count", type=int, default=10_000)
    parser.add_argument("--start-id", type=int, default=600_001)
    parser.add_argument("--url", default="http://localhost:8080")
    parser.add_argument("--username", default=os.getenv("ADMIN_USERNAME", "admin"))
    args = parser.parse_args()
    if args.count < 1 or args.start_id < 100_000 or args.start_id + args.count - 1 > 999_999:
        parser.error("Укажите положительное количество и диапазон ИСУ от 100000 до 999999.")

    base_url = args.url.rstrip("/")
    password = os.getenv("ADMIN_PASSWORD") or getpass.getpass("Пароль администратора: ")
    credentials = {"username": args.username, "password": password}
    created = 0
    skipped = 0
    step = "вход"

    try:
        token = request(base_url, "/api/auth/login", credentials)["accessToken"]
        for index in range(args.count):
            student_id = args.start_id + index
            step = f"ИСУ {student_id}"
            data = student_data(student_id, index)

            try:
                try:
                    request(base_url, "/api/requests", data, token)
                except HTTPError as error:
                    if error.code != 401:
                        raise
                    error.close()
                    token = request(base_url, "/api/auth/login", credentials)["accessToken"]
                    request(base_url, "/api/requests", data, token)
                created += 1
            except HTTPError as error:
                if error.code != 409:
                    raise
                error.close()
                skipped += 1

            processed = index + 1
            if processed % 500 == 0 or processed == args.count:
                print(f"{processed}/{args.count}: добавлено {created}, пропущено {skipped}", flush=True)
    except HTTPError as error:
        print(f"{step}: HTTP {error.code}. Добавлено {created}, пропущено {skipped}.", file=sys.stderr)
        error.close()
        return 1
    except (URLError, TimeoutError, ValueError, KeyError) as error:
        print(f"{step}: {error}. Добавлено {created}, пропущено {skipped}.", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
