
import { chromium } from "playwright";

export async function chromiumMissing() {
  try {
    await (await chromium.launch()).close();
    return false;
  } catch (err) {
    if (err.message.includes("Executable doesn't exist")) return "Playwright Chromium is not installed";
    throw err;
  }
}
