"""Start the application: python run.py [--port 8000] [--reset] [--empty]"""
import argparse, os
from app import seed, store
from app.server import app

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--reset", action="store_true", help="delete the database and reload demo data")
    ap.add_argument("--empty", action="store_true", help="do not load synthetic demo data")
    a = ap.parse_args()
    if a.reset and os.path.exists(store.DB):
        os.remove(store.DB)
    if not a.empty and store.count() == 0:
        print("Analysing synthetic demonstration complaints...")
        seed.seed()
    print(f"Open http://127.0.0.1:{a.port}")
    app.run(host="127.0.0.1", port=a.port, threaded=True)
