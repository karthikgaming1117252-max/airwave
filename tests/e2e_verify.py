import time
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:4173"

def run_profile(name, context_options):
    print(f"\n=== Testing Profile: {name} ===")
    with sync_playwright() as p:
        browser = p.chromium.launch(
            executable_path="/usr/bin/google-chrome",
            headless=True,
            args=[
                "--use-fake-device-for-media-stream",
                "--use-fake-ui-for-media-stream",
                "--enable-webgl",
                "--ignore-gpu-blocklist",
                "--no-sandbox",
            ],
        )
        context = browser.new_context(**context_options)
        page = context.new_page()

        errors = []
        page.on("pageerror", lambda err: errors.append(f"PAGEERROR: {err}"))
        page.on("console", lambda msg: errors.append(f"CONSOLE_ERR: {msg.text}") if msg.type == "error" else None)

        t0 = time.perf_counter()
        page.goto(URL, wait_until="networkidle")
        load_ms = round((time.perf_counter() - t0) * 1000)

        manifest_href = page.locator('link[rel="manifest"]').get_attribute("href")
        sw_ready = page.evaluate("""async () => {
            if (!('serviceWorker' in navigator)) return false;
            const reg = await navigator.serviceWorker.ready;
            return !!reg.active;
        }""")

        # Start Studio
        page.click("#btn-start-studio")
        page.wait_for_selector("#btn-start-studio", state="detached", timeout=15000)
        page.wait_for_timeout(1600)

        video_state = page.evaluate("""() => {
            const v = document.querySelector('video');
            return {
                readyState: v ? v.readyState : 0,
                width: v ? v.videoWidth : 0,
                height: v ? v.videoHeight : 0,
            };
        }""")

        # Switch all 5 instruments
        for inst in ["synth", "guitar", "harp", "custom-string", "piano"]:
            page.click(f"#inst-{inst}")

        # Toggle interaction modes, skeleton, sustain, edit keys
        page.click("#btn-interaction-mode")
        page.click("#btn-interaction-mode")
        page.click("#btn-skeleton")
        page.click("#btn-skeleton")
        page.click("#btn-sustain")
        page.click("#btn-edit-keys")
        page.click("#btn-edit-keys")

        # Record & stop
        page.click("#btn-record")
        page.wait_for_timeout(450)
        page.click("#btn-record")
        page.wait_for_selector("#tab-rec", timeout=5000)
        rec_text = page.locator("#tab-rec").inner_text()

        # Perf telemetry
        page.click("#tab-perf")
        perf_stats = page.locator(".stat-grid").inner_text().replace("\n", " | ")

        print(f"Load time: {load_ms}ms")
        print(f"Manifest: {manifest_href}, SW Active: {sw_ready}")
        print(f"Camera Stream: {video_state['width']}x{video_state['height']} (readyState={video_state['readyState']})")
        print(f"Recording Tab: {rec_text}")
        print(f"Perf Telemetry: {perf_stats}")
        print(f"Errors ({len(errors)}): {errors}")

        browser.close()
        return {
            "name": name,
            "load_ms": load_ms,
            "manifest": manifest_href,
            "sw_ready": sw_ready,
            "video": video_state,
            "rec_text": rec_text,
            "errors": errors,
        }

def main():
    results = [
        run_profile("Ubuntu Desktop (1280x800)", {
            "viewport": {"width": 1280, "height": 800},
            "user_agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "permissions": ["camera"],
        }),
        run_profile("Android Mobile Portrait (390x844)", {
            "viewport": {"width": 390, "height": 844},
            "has_touch": True,
            "is_mobile": True,
            "user_agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
            "permissions": ["camera"],
        }),
        run_profile("Android Mobile Landscape (844x390)", {
            "viewport": {"width": 844, "height": 390},
            "has_touch": True,
            "is_mobile": True,
            "user_agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
            "permissions": ["camera"],
        }),
    ]
    total_errors = sum(len(r["errors"]) for r in results)
    if total_errors > 0:
        print("\nFAILED: Errors detected.")
        sys.exit(1)
    print("\nALL E2E PROFILES PASSED!")

if __name__ == "__main__":
    main()
