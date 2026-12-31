import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { chromium } from "playwright";

import { chromiumMissing } from "./chromium.js";
import { dialogPlan, recovering } from "../drive/core/answers.js";
import { buildQuestions } from "../drive/core/drive.js";
import { driveWeb as drive } from "../drive/web/drive.js";
import { scrollMain } from "../lib/dom.js";
import { namedKey, namedTarget } from "../drive/core/names.js";
import { carryLedger, checkParts, currentPart, goalParts, missingBeforeLast, moveOn, newLedger, pressedPart, reopenLater } from "../drive/core/ledger.js";
import { candidateValues, forgetTyped, partValues, pending, quantities, standaloneSelects, valueShown, withNameParts } from "../drive/core/values.js";
import { elementAt } from "../lib/point.js";
import { describe as describeEl } from "../drive/core/elements.js";
import { observe } from "../drive/web/observe.js";
import { domMoved, readMessages, settle, watchMessages } from "../drive/web/feedback.js";
import { driveHandlers, pauseReport, report, sameGoal } from "../drive/tools.js";

describe("drive: questions", () => {
  it("takes secrets by name, given values and what the goal quotes", () => {
    const v = candidateValues('Search "pliers" and buy 2', { QTY: "2" }, ["QA_PASSWORD"]);
    assert.deepEqual(v.QTY, { value: "2", secret: false });
    assert.deepEqual(v.QA_PASSWORD, { value: "", secret: true });
    assert.deepEqual(v.quoted_1, { value: "pliers", secret: false });
  });

  it("takes a number the goal says to type as a value, quoted or not, and not the number of a part", () => {
    assert.deepEqual(Object.values(candidateValues("Type 42 into the number field")).map((v) => v.value), ["42"]);
    assert.deepEqual(Object.values(candidateValues("Escribí 3,5 en el campo y 2) enviá")).map((v) => v.value), ["3,5"]);
    assert.deepEqual(candidateValues("1) Open Lesson 23. 2) Listen"), {});
  });

  it("splits a numbered goal", () => {
    assert.deepEqual(goalParts("1) log in 2) open the cart"), ["1) log in", "2) open the cart"]);
    assert.deepEqual(goalParts("just log in"), []);
  });

  it("sends a secret's name and never a value", () => {
    const obs = { url: "https://app.test/", title: "Login", headings: [], text: "", canScroll: false,
      elements: [{ id: "e1", tag: "input", role: "textbox", name: "Password", type: "password", value: "", placeholder: "",
        href: "", states: [], kind: "fill", inView: true, form: 0 }] };
    const values = { QA_PASSWORD: { value: "", secret: true } };
    const b = buildQuestions({ goal: "log in", obs, values, typed: {}, lastFill: null, n: 1, history: [] });
    assert.equal(b.state.provided_values.QA_PASSWORD, "<secret QA_PASSWORD>");
    assert.match(b.questions["bind:QA_PASSWORD"].instructions, /the secret value named "QA_PASSWORD"/);
    assert.equal(b.questions.action.criteria.back, undefined, "no back on the first step");
  });

  it("binds only above the threshold and skips a value already in place", () => {
    const el = { id: "e1", value: "pliers", form: 0 };
    const A = { "bind:quoted_1": { choice: "e1", probabilities: { e1: 0.9, none: 0.1 } } };
    const ctx = { obs: { elements: [el] }, values: { quoted_1: { value: "pliers", secret: false } }, typed: {}, selects: [] };
    assert.equal(pending(A, ctx, 0.6).length, 0, "already holds the value");
    el.value = "";
    assert.equal(pending(A, ctx, 0.6).length, 1);
    assert.equal(pending(A, ctx, 0.95).length, 0);
  });

  it("reports how it ended and each step", () => {
    const text = report({ result: "done", reason: "seen", steps: [{ n: 1, ok: true, summary: "clicked e1" }], calls: 1, ms: 1500 });
    assert.match(text, /^[Tt]he executor finished: seen\. 1 steps, 1 calls to the executor, 2 s\.\n1\. clicked e1$/);
  });
});

const PAGE = `<!doctype html><html><body>
<form id="f"><label>Email <input id="email"></label><label>Password <input id="pw" type="password"></label>
<button type="submit">Sign in</button></form>
<script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault();
  document.body.innerHTML = "<h1>Welcome " + document.getElementById("email").value + "</h1>"; });</script>
</body></html>`;

describe("drive: drive", async () => {
  const missing = await chromiumMissing();
  let browser;
  let page;
  before(async () => {
    if (missing) return;
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.setContent(PAGE);
  });
  after(async () => browser?.close());

  it("fills the bound fields before the form's button and stops when the executor sees the goal done", { skip: missing }, async () => {
    const asked = [];
    const done = [];
    const ask = async (body) => {
      asked.push(body);
      const ids = Object.fromEntries(body.state.interactive_elements.map((l) => {
        const [id, d] = l.split(": ");
        return [d.split('"')[1], id];
      }));
      if (asked.length === 1) {
        return { answers: { done: { noul: 0.05 },
          action: { choice: "click", probabilities: { click: 0.8, fill: 0.2 } },
          click_target: { choice: ids["Sign in"], probabilities: { [ids["Sign in"]]: 0.9 } },
          "bind:QA_EMAIL": { choice: ids.Email, probabilities: { [ids.Email]: 0.95, none: 0.05 } },
          "bind:QA_PASSWORD": { choice: ids.Password, probabilities: { [ids.Password]: 0.9, none: 0.1 } } } };
      }
      return { answers: { done: { noul: 0.97 }, action: { choice: "done", probabilities: { done: 1 } } } };
    };
    const secrets = { QA_EMAIL: "qa@example.test", QA_PASSWORD: "hunter2" };
    const acted = [];
    const actions = {
      click: async (sel, label) => { acted.push(["click", label]); await page.click(sel); },
      fill: async (sel, v, label) => {
        acted.push(["fill", label, v.secret ?? v.text]);
        await page.fill(sel, v.secret ? secrets[v.secret] : v.text);
        if (v.secret) await page.locator(sel).evaluate((el) => el.setAttribute("data-thulu-secret", ""));
      },
      select: async () => {}, press: async () => {}, scroll: async () => {}, navigate: async () => {},
    };
    const out = await drive({ page: () => page, actions, ask, goal: "Sign in", secrets: ["QA_EMAIL", "QA_PASSWORD"],
      control: { stop: false }, emit: (e) => done.push(e) });

    assert.equal(out.result, "done", out.reason);
    assert.deepEqual(acted.map((a) => a[0]), ["fill", "fill"], "the click became filling its form first");
    assert.deepEqual(acted.map((a) => a[2]), ["QA_EMAIL", "QA_PASSWORD"], "secrets go by name");
    for (const body of asked) assert.doesNotMatch(JSON.stringify(body), /hunter2|qa@example\.test/, "a value reached the executor");
    assert.ok(done.some((e) => e.state === "decided" && e.policy === "fill_before_click"));
    assert.equal(done.at(-1).state, "ended");
  });
});

describe("streams", () => {
  it("are told by their type or a whole segment of the URL, not by letters inside a word", async () => {
    const { streaming } = await import("../lib/requests.js");
    const r = (url, type = "fetch") => ({ url: () => url, resourceType: () => type });
    assert.equal(streaming(r("https://a.test/api/addresses")), false);
    assert.equal(streaming(r("https://a.test/delivery/1")), false);
    assert.equal(streaming(r("https://a.test/socket.io/?EIO=4&transport=polling")), true);
    assert.equal(streaming(r("https://a.test/x", "eventsource")), true);
  });
});

describe("dialog plans", () => {
  it("dismiss only when the part speaks of the dialog and says to cancel it, and give a prompt the part's value", () => {
    assert.deepEqual(dialogPlan("Click for JS Confirm and dismiss it"), { accept: false });
    assert.deepEqual(dialogPlan("Click for JS Prompt and type hello into it"), { accept: true, text: "hello" });
    assert.equal(dialogPlan("Cancel the order"), null, "the app's Are you sure? is confirmed");
    assert.equal(dialogPlan("Click for JS Alert"), null);
    assert.equal(dialogPlan("Cancel order #123 and confirm the cancellation"), null);
    assert.equal(dialogPlan("Confirm the booking and close the summary"), null);
    assert.equal(dialogPlan("Confirmá la cancelación del pedido"), null);
    assert.deepEqual(dialogPlan("Click Delete and press Cancel in the confirmation dialog"), { accept: false });
  });
});

describe("labeled values", () => {
  it("take what follows a field's label in the goal, and nothing from a one-word label before plain words", async () => {
    const { withLabeledValues } = await import("../drive/core/values.js");
    const obs = { elements: [{ id: "e1", kind: "fill", name: "Contact Name" }, { id: "e2", kind: "fill", name: "Contact number" }, { id: "e3", kind: "fill", name: "Name" }, { id: "e4", kind: "click", name: "Register" }] };
    const got = (g, values = {}) => Object.fromEntries(Object.entries(withLabeledValues(values, obs, g)).map(([k, v]) => [k, v.value]));
    assert.deepEqual(got("Fill contact name Ana Lopez, contact number 012-3456789 and register"), { field_e1: "Ana Lopez", field_e2: "012-3456789" });
    assert.deepEqual(got("Open the product name page"), {}, "no fill verb");
    assert.deepEqual(got("Fill the name field and send"), {}, "a one-word label before plain words");
    assert.deepEqual(got('Fill contact name "Ana Lopez"', { quoted_1: { value: "Ana Lopez", secret: false } }), { quoted_1: "Ana Lopez" }, "already a value");
  });
});

describe("named keys", () => {
  it("are the keys a part asks to press, as Playwright names them, and nothing else", () => {
    assert.equal(namedKey("Press the Tab key in the input field"), "Tab");
    assert.equal(namedKey("Hit Escape to close the menu"), "Escape");
    assert.equal(namedKey("Press the down arrow twice"), "ArrowDown");
    assert.equal(namedKey("Apretá la tecla Tab"), "Tab");
    assert.equal(namedKey("Press Tab"), "Tab");
    assert.equal(namedKey("Press the Home key"), "Home");
    assert.equal(namedKey("Press the Home button"), null, "a button called Home");
    assert.equal(namedKey("Press Delete on the first row"), null, "a Delete button");
    assert.equal(namedKey("Open the Home page"), null);
    assert.equal(namedKey("Press Save"), null);
  });
});

describe("recovery clicks", () => {
  it("follow a page that showed an error or a server failure, not a confirmation or a refusal of input", () => {
    assert.equal(recovering({ said: ["Error Occured, Try Again"], refused: [] }), true);
    assert.equal(recovering({ said: [], refused: [{ method: "GET", path: "/api", status: 503 }] }), true);
    assert.equal(recovering({ said: ["Added to cart"], refused: [] }), false);
    assert.equal(recovering({ said: [], refused: [{ method: "POST", path: "/login", status: 401 }] }), false);
    assert.equal(recovering(undefined), false);
  });
});

describe("named targets", () => {
  it("take the button the part names word for word when the executor is unsure, and only then", () => {
    const els = ["88", "95", "119", "Lesson"].map((name, i) => ({ id: `e${i}`, name }));
    const unsure = { choice: "e1", probabilities: { e0: 0.2, e1: 0.23, e2: 0.04 } };
    assert.equal(namedTarget(unsure, els, "2) Open Lessons chapter 119", 0.5)?.id, "e2");
    assert.equal(namedTarget({ ...unsure, probabilities: { e1: 0.8 } }, els, "Open Lessons chapter 119", 0.5), null, "The executor was sure");
    assert.equal(namedTarget(unsure, els, "Open chapter 1190", 0.5), null, "a number inside another is not named");
    const one = [{ id: "e0", name: "1" }, { id: "e1", name: "95" }];
    assert.equal(namedTarget({ choice: "e1", probabilities: { e1: 0.2 } }, one, "1) Open Lessons chapter 119", 0.5), null, "the part's number");
    const guests = [{ id: "plus", name: "+" }, { id: "minus", name: "−" }, { id: "day2", name: "2" }];
    assert.equal(namedTarget({ choice: "plus", probabilities: { plus: 0.4, minus: 0.35 } }, guests, "Choose 2 guests", 0.5), null, "The executor gave the day nothing");
    assert.equal(namedTarget({ choice: "e1", probabilities: { e0: 0.2, e1: 0.23 } }, els, "Open Lesson 119", 0.5), null, "two named, the executor gave neither anything");
    assert.equal(namedTarget(unsure, els, "Open Lesson 119", 0.5)?.id, "e2", "two named: the one the executor gave something");
  });
});

describe("drive: values", () => {
  it("takes the words a goal says to type, unquoted, but not what it says to open", () => {
    const v = (g) => Object.values(candidateValues(g)).map((x) => x.value);
    assert.deepEqual(v("1) Type Ana Test as your name 2) Submit the form"), ["Ana Test"]);
    assert.deepEqual(v("1) Search for iPhone 2) Open the iPhone product page"), ["iPhone"]);
    assert.deepEqual(v("Search the docs for Array.prototype.map"), ["Array.prototype.map"]);
    assert.deepEqual(v("Escribí Marta Gómez en el nombre"), ["Marta Gómez"]);
    assert.deepEqual(v("Enter the shop and buy"), []);
    assert.deepEqual(v("1) Open Lessons chapter 119"), []);
    assert.deepEqual(v("Enter code 1234 and submit"), ["1234"]);
    assert.deepEqual(v("Look up order 5521"), ["5521"]);
    assert.deepEqual(v("Ingresá al panel de control"), []);
    assert.deepEqual(v("Press the Tab key in the input field"), []);
    assert.deepEqual(v("Input 42 in the amount box"), ["42"]);
    assert.deepEqual(v("1) Type 42 into the number input 2) Type hello world into the text input 3) Display the inputs"), ["42", "hello world"]);
    assert.deepEqual(v("Ingresá con tu usuario admin"), []);
  });

  it("finds a part's value where a person would: typed, in a field, on the page or in the address", () => {
    assert.deepEqual(partValues("2) Deposit 150"), ["150"]);
    assert.deepEqual(partValues("1) Open the Travel category"), []);
    const obs = { url: "https://shop.test/search?q=hand+saw", text: "Balance: $1,000.00", elements: [{ value: "Ana" }] };
    const typed = new Set(["Deposit later"]);
    assert.equal(valueShown("150", { typed: new Set(["150"]), obs }), true, "typed, though the field emptied");
    assert.equal(valueShown("hand saw", { typed, obs }), true, "in the address");
    assert.equal(valueShown("ana", { typed, obs }), true, "in a field");
    assert.equal(valueShown("150", { typed, obs }), false);
  });

  it("takes an amount right after the verb and the numbers of a sum, not a count or a chapter", () => {
    const v = (g) => Object.values(candidateValues(g)).map((x) => x.value);
    assert.deepEqual(v("1) Log in as Harry Potter 2) Deposit 150"), ["150"]);
    assert.deepEqual(v("Withdraw $20.50 from savings"), ["20.50"]);
    assert.deepEqual(v("Calculate 12 plus 30"), ["12", "30"]);
    assert.deepEqual(v("Pay 3 invoices"), []);
    assert.deepEqual(v("1) Open 119"), []);
  });

  it("takes dates, times at a time, and numbers a goal sets, but not a ratio", () => {
    const v = (g) => Object.values(candidateValues(g)).map((x) => x.value);
    assert.deepEqual(v("Set Select Date to 05/20/2026"), ["05/20/2026"]);
    assert.deepEqual(v("set the quantity to 3"), ["3"]);
    assert.deepEqual(v("Reservá a las 14:30"), ["14:30"]);
    assert.deepEqual(v("Abrí Escala 3:16"), []);
    assert.deepEqual(v("use version 1.20.10"), [], "a version is not a date");
    assert.deepEqual(v("call 11-22-3333"), [], "nor is a phone");
  });

  it("takes the quantities a goal names as values, once, and not the numbers of its parts", () => {
    assert.deepEqual(quantities("1) Find the cheapest hammer and add 3 units of it. If the store refuses 3 units, add 3 units of the next. 2) Add exactly one pliers"), ["3"]);
    assert.deepEqual(quantities("buy 2 pcs, quantity: 5, then x4"), ["2", "5", "4"]);
    assert.deepEqual(quantities("agregá 3 unidades del martillo"), ["3"]);
    assert.deepEqual(quantities("pay $43.61 for 1) the order 2) the tip"), []);
    assert.deepEqual(candidateValues("add 3 units", {}).quantity_1, { value: "3", secret: false });
    assert.equal(candidateValues("add 3 units", { QUANTITY: "3" }).quantity_1, undefined, "a value already given is not repeated");
  });
});

describe("drive: parts", () => {
  it("does not reopen a part an earlier round proved or the tester confirmed", () => {
    const L = newLedger("", [{ do: "a" }, { do: "b" }, { do: "c" }]);
    Object.assign(L[1], { done: true, kept: true });
    Object.assign(L[2], { done: true, confirmed: true });
    L[0].done = true;
    assert.deepEqual(reopenLater(L, [1], false), []);
  });

  it("closes a part that only asks to press the element just clicked, and no other", () => {
    const L = newLedger("", [{ do: "Press the Hiding Button", done_when: "the Hiding Button was pressed" }, { do: "Remove the checkbox", done_when: "the page says It's gone!" }]);
    assert.equal(pressedPart(L, { name: "Other" }, "x"), null);
    assert.equal(pressedPart(L, { name: "Hiding Button" }, "step 1")?.n, 1);
    assert.equal(L[0].proof, "step 1");
    assert.equal(pressedPart(L, { name: "Remove" }, "step 2"), null, "a part with an outcome to see needs the executor's proof");
    const M = newLedger("", [{ do: "Apretá el botón \"My Button\"" }]);
    assert.equal(pressedPart(M, { name: "My\u00a0Button" }, "s")?.n, 1);
    const N = newLedger("", [{ do: "Click Add to cart and check the cart shows 1", done_when: "the cart was clicked" }]);
    assert.equal(pressedPart(N, { name: "Cart" }, "s"), null, "a part that asks for more than the press");
    const O = newLedger("", [{ do: "Click Submit order" }]);
    assert.equal(pressedPart(O, { name: "Submit" }, "s"), null, "a name inside the part is not the part's name");
    const R = newLedger("", [{ do: "Press the button that appears after loading", done_when: "the button was pressed" }]);
    assert.equal(pressedPart(R, { name: "Home" }, "s"), null);
    assert.equal(pressedPart(R, { name: "Button Appearing After Delay" }, "s")?.n, 1, "described, and the press is all of it");
    const D = newLedger("", [{ do: "Click the Delete all button", done_when: "the button was pressed" }]);
    assert.equal(pressedPart(D, { name: "Delete" }, "s"), null, "Delete is not Delete all");
    const Q = newLedger("", [{ do: "Press Save", check: true }]);
    assert.equal(pressedPart(Q, { name: "Save" }, "s"), null, "a part the agent checks is confirmed by the agent");
  });

  it("does not close a search the run never typed when the executor jumps past it", () => {
    const L = newLedger("", [{ do: "Search for iPhone" }, { do: "Open the iPhone page" }, { do: "Add it to the cart" }]);
    assert.deepEqual(moveOn(L, { choice: "part3", probabilities: { part3: 0.9 } }, 0.6, "s", { typed: false }), [2]);
    assert.equal(L[0].done, false);
    assert.deepEqual(moveOn(L, { choice: "part3", probabilities: { part3: 0.9 } }, 0.6, "s", { typed: true }), [1]);
  });

  it("closes the parts before the one the executor, sure enough, says it is on", () => {
    const ledger = newLedger("x", [{ do: "add the hammer" }, { do: "add the pliers" }, { do: "pay" }]);
    assert.deepEqual(moveOn(ledger, { choice: "part2", probabilities: { part2: 0.55 } }, 0.6, "s"), [], "not sure enough");
    assert.deepEqual(moveOn(ledger, { choice: "part3", probabilities: { part3: 0.8 } }, 0.6, "step 9: added"), [1, 2]);
    assert.match(ledger[1].proof, /^[Tt]he executor moved on to part 3; step 9: added/);
    assert.equal(ledger[2].done, false);
    const q = buildQuestions({ goal: "x", obs: { url: "u", title: "", headings: [], text: "", elements: [], canScroll: false },
      values: {}, typed: {}, lastFill: null, n: 1, history: [], ledger });
    assert.deepEqual(Object.keys(q.questions.part.criteria), ["part1", "part2", "part3"]);
  });

  it("closes parts in any order and names the one skipped that was never tried", () => {
    const ledger = newLedger("1) add the hammer 2) add the pliers 3) place the order");
    let r = checkParts(ledger, { "part:1": { noul: 0.9 }, "part:2": { noul: 0.1 } }, 0.7, "step 2: added");
    assert.deepEqual(r.closed, [1]);
    assert.equal(ledger[0].proof, "step 2: added");
    r = checkParts(ledger, { "part:2": { noul: 0.2 }, "part:3": { noul: 0.95 } }, 0.7, "x");
    assert.deepEqual(r.closed, [3]);
    assert.equal(r.skipped.n, 2);
    assert.equal(ledger[1].done, false);
    assert.equal(ledger[1].unsure, undefined);
    assert.deepEqual(missingBeforeLast(ledger).map((p) => p.n), [2]);
  });

  it("proves again a later part that only the starting page showed, once an earlier part is done", () => {
    const ledger = newLedger("1) Open the old orders. 2) Open the new orders.");
    checkParts(ledger, { "part:1": { noul: 0.01 }, "part:2": { noul: 0.98 } }, 0.7, "seen on start");
    const now = checkParts(ledger, { "part:1": { noul: 0.97 }, "part:2": { noul: 0.02 } }, 0.7, "step 1");
    assert.deepEqual(reopenLater(ledger, now.closed, false), [2]);
    assert.equal(ledger[1].done, false);
    const shop = newLedger("1) Add the hammer. 2) Add the pliers.");
    checkParts(shop, { "part:1": { noul: 0.01 }, "part:2": { noul: 0.98 } }, 0.7, "pliers added");
    const later = checkParts(shop, { "part:1": { noul: 0.97 }, "part:2": { noul: 0.9 } }, 0.7, "hammer added");
    assert.deepEqual(reopenLater(shop, later.closed, true), []);
  });

  it("leaves a half-proven part unconfirmed once a later part is done, so the run is not held on it", () => {
    const ledger = newLedger("1) add the cheapest hammer 2) add the pliers 3) check out 4) pay");
    checkParts(ledger, { "part:1": { noul: 0.63 }, "part:2": { noul: 0.1 } }, 0.7, "a");
    assert.equal(currentPart(ledger).n, 1);
    const r = checkParts(ledger, { "part:1": { noul: 0.4 }, "part:2": { noul: 0.95 } }, 0.7, "added pliers");
    assert.deepEqual(r.closed, [2, 1]);
    assert.equal(r.skipped, null);
    assert.equal(ledger[0].unsure, true);
    assert.match(ledger[0].proof, /best 0\.63/);
    assert.equal(currentPart(ledger).n, 3, "the run is still held on part 1");
    assert.deepEqual(missingBeforeLast(ledger).map((p) => p.n), [3], "an unconfirmed part blocks the final click");
    checkParts(ledger, { "part:1": { noul: 0.9 } }, 0.7, "sorted");
    assert.equal(ledger[0].done, true);
    assert.equal(ledger[0].unsure, false);
  });

  it("carries proven parts to the next round: as they are in the same browser, as a hint in another", () => {
    const goal = "1) add the hammer 2) add the pliers 3) pay";
    const prev = newLedger(goal);
    Object.assign(prev[0], { done: true, proof: "step 9: Claw Hammer added x3" });
    const same = carryLedger(goal, prev, true);
    assert.equal(same[0].done, true);
    const other = carryLedger(goal.replace("3) pay", "3) pay with cash"), prev, false);
    assert.equal(other[0].done, false, "a guest cart does not survive a new browser");
    assert.equal(other[0].before, "step 9: Claw Hammer added x3");
    const b = buildQuestions({ goal, obs: { url: "u", title: "", headings: [], text: "", elements: [], canScroll: false },
      values: {}, typed: {}, lastFill: null, n: 1, history: [], ledger: other, facts: ["clicked Add on /thor → server refused: POST /carts 400"] });
    assert.equal(b.state.parts[0].done_in_earlier_browser, "step 9: Claw Hammer added x3");
    assert.deepEqual(b.state.site_said, ["clicked Add on /thor → server refused: POST /carts 400"]);
    assert.ok(sameGoal(goal, goal.replace("3) pay", "3) pay with cash")), "a reworded part made it another goal");
    assert.ok(!sameGoal(goal, "log out"));
  });

  it("splits a name for a page that asks first and last name apart, and types one value per field", () => {
    const fields = [{ id: "e1", kind: "fill", name: "First name", value: "", form: 0 }, { id: "e2", kind: "fill", name: "Last name", value: "", form: 0 }];
    const values = { NAME: { value: "Ana Tester", secret: false }, ZIP: { value: "2000", secret: false }, PAY: { value: "Cash on Delivery Now Please", secret: false } };
    const v = withNameParts(values, { elements: fields });
    assert.equal(v["NAME.first"].value, "Ana");
    assert.equal(v["NAME.last"].value, "Tester");
    assert.equal(v["ZIP.first"], undefined);
    assert.equal(withNameParts(values, { elements: [fields[0]] })["NAME.first"], undefined, "split without a last-name field");
    const A = { "bind:NAME": { choice: "e1", probabilities: { e1: 0.7 } }, "bind:NAME.first": { choice: "e1", probabilities: { e1: 0.9 } } };
    const out = pending(A, { obs: { elements: fields }, values: v, typed: {}, selects: [] }, 0.6);
    assert.deepEqual(out.map((f) => f.key), ["NAME.first"], "two values typed into one field");
    const todo = [{ id: "e2", kind: "fill", name: "What needs to be done?", value: "", form: -1 }];
    const q = { quoted_1: { value: "Buy milk" }, quoted_2: { value: "Walk the dog" }, quoted_3: { value: "Write the report" } };
    const B = Object.fromEntries(Object.keys(q).map((k) => [`bind:${k}`, { choice: "e2", probabilities: { e2: 0.99 } }]));
    assert.deepEqual(pending(B, { obs: { elements: todo }, values: q, typed: {}, selects: [] }, 0.6).map((f) => f.key), ["quoted_1"]);
  });

  it("sets a list's sort before a click elsewhere, but not a dropdown of the clicked button's form", () => {
    const sort = { id: "e1", kind: "select", form: -1 };
    const country = { id: "e2", kind: "select", form: 0 };
    const obs = { elements: [sort, country, { id: "e3", kind: "fill", form: 0 }, { id: "e4", kind: "click", form: -1 }, { id: "e5", kind: "click", form: 0 }] };
    const fills = [{ type: "select", el: sort, opt: "Price (Low - High)" }, { type: "select", el: country, opt: "Argentina" }];
    assert.deepEqual(standaloneSelects(fills, obs, obs.elements[3]).map((f) => f.el.id), ["e1"]);
  });

  it("forgets a value typed on another page or no longer in its field", () => {
    const values = { ZIP: { value: "2000", secret: false }, PW: { value: "", secret: true } };
    const typed = { ZIP: { el: "e17", url: "https://shop.test/billing" }, PW: { el: "e3", url: "https://shop.test/login" } };
    const obs = { url: "https://shop.test/billing", elements: [{ id: "e17", kind: "fill", value: "" }] };
    forgetTyped(typed, obs, values);
    assert.deepEqual(typed, {}, "an empty field and another page still counted as filled");
    const kept = { ZIP: { el: "e17", url: "https://shop.test/billing" } };
    forgetTyped(kept, { url: "https://shop.test/billing", elements: [{ id: "e17", kind: "fill", value: "2000" }] }, values);
    assert.equal(kept.ZIP.el, "e17");
    const todo = { quoted_1: { value: "Buy milk" } };
    const sentTyped = { quoted_1: { el: "e2", url: "https://todo.test/", submitted: true } };
    forgetTyped(sentTyped, { url: "https://todo.test/", elements: [{ id: "e2", kind: "fill", value: "" }] }, todo);
    assert.equal(sentTyped.quoted_1?.sent, true);
    const again = pending({ "bind:quoted_1": { choice: "e2", probabilities: { e2: 0.99 } } },
      { obs: { elements: [{ id: "e2", kind: "fill", value: "" }] }, values: todo, typed: sentTyped, selects: [] }, 0.6);
    assert.deepEqual(again, []);
    const q = buildQuestions({ goal: "add 'Buy milk'", obs: { url: "https://todo.test/", title: "", text: "", headings: [], canScroll: false,
      elements: [{ id: "e2", kind: "fill", role: "textbox", name: "New todo", value: "", states: [] }] },
      values: todo, typed: sentTyped, lastFill: null, n: 3, history: [] });
    assert.equal(q.actionCrit.fill, undefined, "typing is offered with nothing left to type");
  });

  it("says what an unnamed control is from its markup", () => {
    const el = { role: "menuitem", name: "3", marked: "cart shopping", states: [], inView: true, href: "/checkout" };
    assert.match(describeEl(el), /menuitem "3" → \/checkout marked "cart shopping"/);
  });
});

describe("drive: loops", async () => {
  const missing = await chromiumMissing();
  let browser;
  let page;
  before(async () => {
    if (missing) return;
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.route("http://shop.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      const body = {
        "/p": "<h1>Hammer</h1><p>11.14</p><button>Add</button>",
        "/cart": '<h1>Cart</h1><p>Hammer x1</p><button onclick="location.href=\'/done\'">Place order</button>',
        "/done": "<h1>Thanks</h1><p>Your order number is 42.</p>",
        "/qty": '<h1>Claw Hammer</h1><label>Quantity <input type="number" value="1"></label><button>Increase quantity</button><button>Add to cart</button>',
        "/dead": "<h1>Dead</h1><button>Nothing</button>",
        "/rm": '<h1>Controls</h1><div id="box"><input type="checkbox"> A checkbox</div><button onclick="document.getElementById(\'box\').remove(); document.querySelector(\'p\').textContent = \'It is gone!\'">Remove</button><p></p><input id="txt" disabled>',
        "/rs": '<h1>Pick</h1><div>Select Value</div><div><input role="combobox" aria-expanded="false" oninput="this.setAttribute(\'aria-expanded\', \'true\'); document.getElementById(\'l\').hidden = false"></div><div id="l" role="listbox" hidden><div role="option" onclick="document.getElementById(\'v\').textContent = this.textContent; document.getElementById(\'l\').hidden = true; document.querySelector(\'input\').setAttribute(\'aria-expanded\', \'false\'); document.querySelector(\'input\').value = \'\'">Group 2, option 1</div></div><p id="v"></p>',
        "/grow": '<h1>Grow</h1><div id="l"><button>Item 1</button></div><script>document.addEventListener("click", (e) => { if (e.target.tagName !== "BUTTON") return; const b = document.createElement("button"); b.textContent = "Item " + (document.querySelectorAll("#l button").length + 1); document.getElementById("l").append(b); });</script>',
        "/filter": '<h1>Saws</h1><label><input type="checkbox"> Hand Saw</label><a href="/p">Wood Saw</a>',
        "/list": '<h1>Hammers</h1><label>Sort <select><option>Name (A - Z)</option><option>Price (Low - High)</option></select></label> <a href="/p">Hammer</a>',
        "/add": '<h1>Thor Hammer</h1><button onclick="fetch(\'/api/cart\', { method: \'POST\' }).then(() => { document.querySelector(\'p\').textContent = \'added\'; })">Add to cart</button><p></p>',
      }[path] ?? '<h1>Tools</h1><a href="/p">Hammer</a> <a href="/cart">Cart</a>';
      if (path === "/api/cart") return route.fulfill({ contentType: "application/json", body: "{}" });
      return route.fulfill({ contentType: "text/html", body });
    });
  });
  after(async () => browser?.close());

  const idOf = (body, name) => body.state.interactive_elements.find((l) => l.includes(`"${name}"`))?.split(":")[0];
  const navActions = () => ({
    click: async (sel) => { await page.click(sel); await page.waitForLoadState(); },
    navigate: async (url) => { await page.goto(url); },
    fill: async () => {}, select: async (sel, v) => { await page.selectOption(sel, v); }, press: async () => {}, scroll: async () => {},
  });

  const wantsToFill = (body, click) => {
    const binds = Object.fromEntries(Object.keys(body.questions).filter((k) => k.startsWith("bind:"))
      .map((k) => [k, k === "bind:quantity_1" || k === "bind:QUANTITY"
        ? { choice: idOf(body, "Quantity"), probabilities: { [idOf(body, "Quantity")]: 0.95, none: 0.05 } }
        : { choice: "none", probabilities: { none: 1 } }]));
    const id = idOf(body, "Increase quantity");
    return { answers: { done: { noul: 0.05 }, last_ok: { noul: 0.9 }, ...binds,
      action: { choice: "fill", probabilities: { fill: 0.53, back: 0.23, click: 0.17 } },
      click_target: { choice: id, probabilities: { [id]: click, other: 1 - click } } } };
  };
  const finishing = (body, n) => (body.state.history.filter((h) => h.startsWith("step ")).length >= n
    ? { answers: { done: { noul: 0.97 }, action: { choice: "done", probabilities: { done: 1 } } } } : null);
  const qtyActions = (acted) => ({ ...navActions(),
    click: async (sel, label) => { acted.push(["click", label]); await page.click(sel); },
    fill: async (sel, v, label) => { acted.push(["fill", label, v.text]); await page.fill(sel, v.text); },
    navigate: async (url) => { acted.push(["back", url]); await page.goto(url); } });

  it("types a quantity the goal names, with no value given for it", { skip: missing }, async () => {
    await page.goto("http://shop.test/");
    await page.goto("http://shop.test/qty");
    const acted = [];
    const ask = async (body) => finishing(body, 1) ?? wantsToFill(body, 0.3);
    const out = await drive({ page: () => page, actions: qtyActions(acted), ask, goal: "add 3 units of the claw hammer",
      values: { EMAIL: "a@b.test" }, control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.deepEqual(acted[0].slice(0, 1).concat(acted[0][2]), ["fill", "3"]);
  });

  it("never leaves the page when it wants to type and has no value: the sure click, the tester, or not a weak back", { skip: missing }, async () => {
    await page.goto("http://shop.test/qty");
    let acted = [];
    const events = [];
    let out = await drive({ page: () => page, actions: qtyActions(acted), ask: async (b) => finishing(b, 1) ?? wantsToFill(b, 0.81),
      goal: "add the claw hammer", values: { EMAIL: "a@b.test" }, control: { stop: false }, emit: (e) => events.push(e), settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.deepEqual(acted.map((a) => a[0]), ["click"]);
    assert.match(acted[0][1], /Increase quantity/);
    assert.ok(events.some((e) => e.policy === "fill_as_click"));

    await page.goto("http://shop.test/qty");
    acted = [];
    const pauses = [];
    out = await drive({ page: () => page, actions: qtyActions(acted), ask: async (b) => finishing(b, 1) ?? wantsToFill(b, 0.3),
      pause: async (req) => { pauses.push(req); return { values: { QUANTITY: "3" } }; },
      goal: "add the claw hammer", values: { EMAIL: "a@b.test" }, control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.equal(pauses[0].need, "value");
    assert.ok(pauses[0].fields.some((f) => /Quantity/.test(f)));
    assert.match(pauseReport(pauses[0]), /[Tt]he executor wants to type into a field at .* and has no value for it/);
    assert.deepEqual(acted, [["fill", acted[0][1], "3"]]);
    assert.ok(out.history.some((h) => /the tester answered \(values to type: QUANTITY\)/.test(h)));

    await page.goto("http://shop.test/");
    await page.goto("http://shop.test/qty");
    acted = [];
    out = await drive({ page: () => page, actions: qtyActions(acted), ask: async (b) => finishing(b, 1) ?? wantsToFill(b, 0.3),
      goal: "add the claw hammer", values: { EMAIL: "a@b.test" }, control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.deepEqual(acted.map((a) => a[0]), ["click"]);
  });

  it("fills a form before its button, but not before a filter checkbox of the same form", { skip: missing }, async () => {
    await page.setContent(`<form><label>Search <input id="q"></label><label><input type="checkbox" id="h"> Hammer</label>
      <button type="button" onclick="document.body.innerHTML='<h1>Results</h1>'">Search</button></form>`);
    const acted = [];
    let n = 0;
    const ask = async (body) => {
      n++;
      if (n > 1) return { answers: { done: { noul: 0.97 }, action: { choice: "done", probabilities: { done: 1 } } } };
      const id = idOf(body, "Hammer");
      const q = idOf(body, "Search");
      const field = body.state.interactive_elements.find((l) => l.includes("textbox"))?.split(":")[0];
      return { answers: { done: { noul: 0.05 }, action: { choice: "click", probabilities: { click: 0.9 } },
        click_target: { choice: id, probabilities: { [id]: 0.9, [q]: 0.1 } },
        "bind:quoted_1": { choice: field, probabilities: { [field]: 0.9, none: 0.1 } } } };
    };
    const out = await drive({ page: () => page, actions: qtyActions(acted), ask, goal: "filter hammers, later look for 'Long Nose Pliers'",
      control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.deepEqual(acted.map((a) => a[0]), ["click"], "it typed the pliers into the search before ticking the filter");
  });

  it("sorts the list the executor asked for before the click it wanted, and asks again on the sorted list", { skip: missing }, async () => {
    await page.goto("http://shop.test/list");
    const events = [];
    const ask = async (body) => {
      if (body.state.page.url.endsWith("/p")) return { answers: { done: { noul: 0.97 }, action: { choice: "done", probabilities: { done: 1 } } } };
      const sel = Object.keys(body.questions).find((k) => k.startsWith("option:"));
      const id = idOf(body, "Hammer");
      return { answers: { done: { noul: 0.1 }, action: { choice: "click", probabilities: { click: 0.9 } },
        click_target: { choice: id, probabilities: { [id]: 0.9 } }, [sel]: { choice: "o1", probabilities: { o1: 0.9, keep: 0.1 } } } };
    };
    const out = await drive({ page: () => page, actions: navActions(), ask, goal: "open the cheapest hammer",
      control: { stop: false }, emit: (e) => events.push(e), settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.match(out.history[0], /filled e\d+ combobox "Sort.*= "Price \(Low - High\)"/);
    assert.match(out.history[1], /clicked .*Hammer/);
    assert.ok(events.some((e) => e.state === "decided" && e.policy === "select_first"));
  });

  it("asks once before repeating a click that already changed data, and remembers what the site refused", { skip: missing }, async () => {
    await page.goto("http://shop.test/add");
    const events = [];
    const asked = [];
    const ask = async (body) => {
      asked.push(body);
      const adds = body.state.history.filter((h) => /clicked .*Add to cart/.test(h)).length;
      if (adds >= 2) return { answers: { done: { noul: 0.97 }, action: { choice: "done", probabilities: { done: 1 } } } };
      const id = idOf(body, "Add to cart");
      return { answers: { done: { noul: 0.1 }, action: { choice: "click", probabilities: { click: 0.9 } }, last_ok: { noul: 0.9 },
        click_target: { choice: id, probabilities: { [id]: 0.9 } } } };
    };
    const out = await drive({ page: () => page, actions: navActions(), ask, goal: "add the hammer twice",
      control: { stop: false }, emit: (e) => events.push(e) });
    assert.equal(out.result, "done", out.reason);
    const nudges = events.filter((e) => e.state === "nudged" && e.why === "repeat_change");
    assert.equal(nudges.length, 1, "asked more than once, or never");
    assert.equal(out.steps.filter((x) => /Add to cart/.test(x.summary)).length, 2, "the second add did not go through after the warning");
  });

  it("asks the tester when unsure, goes on from the same page with the answer, and never asks twice on one page", { skip: missing }, async () => {
    await page.goto("http://shop.test/");
    const asked = [];
    const pauses = [];
    const events = [];
    const ask = async (body) => {
      asked.push(body);
      if (body.state.page.url.endsWith("/p")) return { answers: { done: { noul: 0.97 }, action: { choice: "done", probabilities: { done: 1 } } } };
      const id = idOf(body, "Hammer");
      const hinted = (body.state.coach_notes ?? []).length > 0;
      const choice = !hinted && body.questions.action.criteria.ask ? "ask" : "click";
      return { answers: { done: { noul: 0.1 }, action: { choice, probabilities: { [choice]: 0.6, click: choice === "ask" ? 0.3 : 0.6 } },
        click_target: { choice: id, probabilities: { [id]: 0.4, other: 0.3 } } } };
    };
    const pause = async (req) => { pauses.push(req); return { hint: "the hammer link opens the product" }; };
    const out = await drive({ page: () => page, actions: navActions(), ask, pause, goal: "open the hammer",
      control: { stop: false }, emit: (e) => events.push(e), settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.equal(pauses.length, 1);
    assert.equal(pauses[0].kind, "help");
    assert.match(pauses[0].options[0].option, /Hammer/);
    assert.deepEqual(asked[1].state.coach_notes, ["the hammer link opens the product"]);
    assert.ok(asked[1].state.history.some((h) => /the tester answered: the hammer link/.test(h)));
    assert.equal(asked[1].questions.action.criteria.ask, undefined, "asked twice on one page");
    assert.ok(events.some((e) => e.state === "paused") && events.some((e) => e.state === "resumed"));
    const plain = buildQuestions({ goal: "x", obs: { url: "u", title: "", headings: [], text: "", elements: [], canScroll: false },
      values: {}, typed: {}, lastFill: null, n: 1, history: [] });
    assert.equal(plain.questions.action.criteria.ask, undefined, "ask offered with nobody to answer");
  });

  it("clicks what the person picked on the page, without asking again", { skip: missing }, async () => {
    await page.goto("http://shop.test/");
    const pauses = [];
    const events = [];
    let questions = 0;
    const ask = async (body) => {
      questions++;
      if (body.state.page.url.endsWith("/p")) return { answers: { done: { noul: 0.97 }, action: { choice: "done", probabilities: { done: 1 } } } };
      const id = idOf(body, "Hammer");
      return { answers: { done: { noul: 0.1 }, action: { choice: "ask", probabilities: { ask: 0.6, click: 0.4 } },
        click_target: { choice: id, probabilities: { [id]: 0.4, other: 0.3 } } } };
    };
    const pause = async (req) => { pauses.push(req); return { by: "person", pick: events.findLast((e) => e.state === "paused").choices[0].id, hint: "" }; };
    const out = await drive({ page: () => page, actions: navActions(), ask, pause, goal: "open the hammer",
      control: { stop: false }, emit: (e) => events.push(e), settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    const asked = events.find((e) => e.state === "paused");
    assert.match(asked.choices[0].name, /Hammer/);
    assert.ok(asked.choices[0].box.width > 0 && asked.choices[0].box.y >= 0);
    assert.equal(asked.choices.length, 1, "an option that is not on the page was offered");
    assert.equal(events.find((e) => e.state === "resumed").by, "person");
    assert.equal(questions, 2, "the picked click was asked again");
    assert.ok(events.some((e) => e.policy === "person_pick" && e.chosen === "click"));
  });

  it("names what is under a point, and never what a field holds", { skip: missing }, async () => {
    await page.setContent('<button aria-label="Pause" style="position:absolute;left:20px;top:20px;width:40px;height:40px"><svg width="20" height="20"></svg></button>'
      + '<input placeholder="Password" value="hunter2" style="position:absolute;left:20px;top:100px;width:200px">');
    const button = await elementAt(page, { x: 40, y: 40 });
    assert.deepEqual([button.name, button.role, button.box.width], ["Pause", "button", 40]);
    assert.equal((await elementAt(page, { x: 60, y: 108 })).name, "Password");
    assert.equal(await elementAt(page, { x: 700, y: 500 }), null);
    assert.equal(button.within, "");
    await page.setContent(`<style>*{margin:0} div{height:60px} button{display:block;width:100px;height:30px}</style>
      <div><h3>First song</h3><button>Play</button></div><div><p>Second song</p><button>Play</button></div>`);
    const boxes = await page.$$eval("button", (all) => all.map((b) => b.getBoundingClientRect().top + 5));
    assert.equal((await elementAt(page, { x: 10, y: boxes[0] })).within, "First song");
    assert.equal((await elementAt(page, { x: 10, y: boxes[1] })).within, "Second song");
  });

  it("waits at a sub-goal marked check, and redoes it when the agent says it is not done", { skip: missing }, async () => {
    await page.goto("http://shop.test/");
    const pauses = [];
    let cartVisits = 0;
    const ask = async (body) => {
      const url = body.state.page.url;
      const q = body.questions;
      const base = { done: { noul: 0.05 }, last_ok: { noul: 0.9 } };
      if (url.endsWith("/cart")) {
        cartVisits++;
        if (!q["part:1"]) return { answers: { ...base, done: { noul: 0.97 }, action: { choice: "done", probabilities: { done: 1 } } } };
        base["part:1"] = { noul: 0.9 };
        const id = body.state.interactive_elements[0].split(":")[0];
        return { answers: { ...base, action: { choice: "click", probabilities: { click: 0.9 } }, click_target: { choice: id, probabilities: { [id]: 1 } } } };
      }
      const id = idOf(body, "Cart");
      return { answers: { ...base, action: { choice: "click", probabilities: { click: 0.9 } }, click_target: { choice: id, probabilities: { [id]: 0.9 } } } };
    };
    const answers = [{ partOk: false, hint: "the cart is empty" }, { partOk: true }];
    const pause = async (req) => { pauses.push(req); return answers.shift(); };
    const goals = [{ do: "Put the hammer in the cart", done_when: "the cart lists Hammer", check: true }, { do: "Finish on the cart" }];
    const acts = { ...navActions(), scroll: async () => {} };
    const out = await drive({ page: () => page, actions: acts, ask, pause, goal: "x", ledger: newLedger("x", goals),
      control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.equal(pauses.length, 2, "it did not wait again after being told the part was not done");
    assert.equal(pauses[0].kind, "checkpoint");
    assert.equal(pauses[0].part.done_when, "the cart lists Hammer");
    assert.ok(out.history.some((h) => /the tester answered \(that part is not done yet\): the cart is empty/.test(h)));
    assert.ok(cartVisits >= 2);
    assert.match(pauseReport(pauses[0]), /[Tt]he executor finished part 1 \(1\) Put the hammer in the cart\) and waits for your check/);
  });

  it("ends as crashed with its steps when the page dies, instead of an error with nothing done", { skip: missing }, async () => {
    const own = await browser.newPage();
    await own.route("http://shop.test/**", (route) => route.fulfill({ contentType: "text/html",
      body: new URL(route.request().url()).pathname === "/p" ? "<h1>Hammer</h1>" : '<h1>Tools</h1><a href="/p">Hammer</a>' }));
    await own.goto("http://shop.test/");
    const ask = async (body) => {
      if (body.state.page.url.endsWith("/p")) {
        await own.close();
        return { answers: { done: { noul: 0.1 }, action: { choice: "scroll", probabilities: { scroll: 0.9 } } } };
      }
      const id = idOf(body, "Hammer");
      return { answers: { done: { noul: 0.1 }, action: { choice: "click", probabilities: { click: 0.9 } }, click_target: { choice: id, probabilities: { [id]: 0.9 } } } };
    };
    const acts = { ...navActions(), click: async (sel) => { await own.click(sel); await own.waitForLoadState(); } };
    const out = await drive({ page: () => own, actions: acts, ask, goal: "open the hammer", control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "crashed", out.reason);
    assert.equal(out.steps.length, 2, "the steps before the crash were lost");
    const text = report(out);
    assert.match(text, /crashed after 2 steps/);
    assert.match(text, /The steps above did happen/);
  });

  it("tells the executor it goes in a circle and takes the repeated action off that page before giving up", { skip: missing }, async () => {
    await page.goto("http://shop.test/");
    const asked = [];
    const events = [];
    const ask = async (body) => {
      asked.push(body);
      if (body.state.page.url.endsWith("/p")) {
        if (body.questions.action.criteria.back) {
          return { answers: { done: { noul: 0.1 }, action: { choice: "back", probabilities: { back: 0.9 } } } };
        }
        return { answers: { done: { noul: 0.97 }, action: { choice: "done", probabilities: { done: 1 } } } };
      }
      const id = idOf(body, "Hammer");
      return { answers: { done: { noul: 0.1 }, action: { choice: "click", probabilities: { click: 0.9 } },
        click_target: { choice: id, probabilities: { [id]: 0.9 } } } };
    };
    const out = await drive({ page: () => page, actions: navActions(), ask, goal: "buy the hammer",
      control: { stop: false }, emit: (e) => events.push(e), settle: async () => {} });

    assert.equal(out.result, "done", out.reason);
    assert.ok(events.some((e) => e.state === "nudged"), "The executor was never told");
    assert.ok(out.history.some((h) => h.startsWith("NOTICE")));
    const last = asked.at(-1);
    assert.equal(last.questions.action.criteria.back, undefined, "back is still offered on the page it looped from");
    assert.ok(last.state.history.some((h) => h.startsWith("NOTICE")), "the notice did not reach the executor");
  });

  it("on a first, unsure done vote looks again instead of taking a runner-up that leaves the page", { skip: missing }, async () => {
    await page.goto("http://shop.test/");
    const acted = [];
    const ask = async (body) => {
      const id = idOf(body, "Cart");
      return { answers: { done: { noul: 0.62 }, last_ok: { noul: 0.9 }, action: { choice: "done", probabilities: { done: 0.6, click: 0.38 } },
        click_target: { choice: id, probabilities: { [id]: 0.9 } } } };
    };
    const out = await drive({ page: () => page, actions: qtyActions(acted), ask, goal: "look at the tools",
      control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.deepEqual(acted, [], "the runner-up link was clicked");
    assert.equal(page.url(), "http://shop.test/");
  });

  it("ends as done when every part has its proof and the executor chooses done, unsure as it is", { skip: missing }, async () => {
    await page.goto("http://shop.test/");
    const events = [];
    const ask = async (body) => {
      const parts = Object.fromEntries(Object.keys(body.questions).filter((k) => k.startsWith("part:")).map((k) => [k, { noul: 0.95 }]));
      return { answers: { done: { noul: 0.41 }, last_ok: { noul: 0.9 }, ...parts, action: { choice: "done", probabilities: { done: 0.7, click: 0.3 } } } };
    };
    const out = await drive({ page: () => page, actions: navActions(), ask, goal: "1) Look at the tools. 2) Find the hammer.",
      control: { stop: false }, emit: (e) => events.push(e), settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.ok(events.some((e) => e.policy === "done_proven"));
  });

  it("clicks the option a typed combobox offers with that text, before the executor can call typing a choice", { skip: missing }, async () => {
    await page.goto("http://shop.test/rs");
    const acted = [];
    let calls = 0;
    const ask = async (body) => {
      calls++;
      const box = idOf(body, "Select Value");
      if (calls === 1) {
        return { answers: { done: { noul: 0.02 }, action: { choice: "fill", probabilities: { fill: 0.9 } },
          "bind:quoted_1": { choice: box, probabilities: { [box]: 0.95 } } } };
      }
      return { answers: { done: { noul: 0.95 }, action: { choice: "done", probabilities: { done: 1 } } } };
    };
    const out = await drive({ page: () => page, actions: qtyActions(acted), ask, goal: "choose 'Group 2, option 1' in Select Value",
      control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.equal(calls, 2, "The executor was asked about the pending option");
    assert.equal(acted[1]?.[0], "click");
    assert.equal(await page.textContent("#v"), "Group 2, option 1");
  });

  it("ends as stuck after many steps that close no part, instead of trying every control in turn", { skip: missing }, async () => {
    await page.goto("http://shop.test/grow");
    const ask = async (body) => {
      const items = body.state.interactive_elements.filter((l) => l.includes("Item"));
      const id = items.at(-1).split(":")[0];
      return { answers: { done: { noul: 0.1 }, last_ok: { noul: 0.9 }, action: { choice: "click", probabilities: { click: 0.9 } },
        click_target: { choice: id, probabilities: { [id]: 0.9 } } } };
    };
    const out = await drive({ page: () => page, actions: navActions(), ask, goal: "find the report",
      control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "stuck", out.reason);
    assert.match(out.reason, /12/);
    assert.equal(out.steps.length, 12);
  });

  it("ends done after pressing what a press-only goal names, though the page shows nothing", { skip: missing }, async () => {
    await page.goto("http://shop.test/dead");
    let calls = 0;
    const ask = async (body) => {
      calls++;
      const id = idOf(body, "Nothing");
      return { answers: { done: { noul: 0.1 }, action: { choice: "click", probabilities: { click: 0.9 } }, click_target: { choice: id, probabilities: { [id]: 0.9 } } } };
    };
    const goals = [{ do: "Press the Nothing button", done_when: "Nothing was pressed" }];
    const out = await drive({ page: () => page, actions: navActions(), ask, goal: "1) Press the Nothing button", ledger: newLedger("", goals),
      control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.equal(calls, 1);
  });

  it("takes a click the page did not answer at all, twice, off that page's options", { skip: missing }, async () => {
    await page.goto("http://shop.test/dead");
    const offered = [];
    const ask = async (body) => {
      const id = idOf(body, "Nothing");
      offered.push(Boolean(id && body.questions.click_target?.criteria?.[id]));
      if (!body.questions.click_target?.criteria?.[id]) return { answers: { done: { noul: 0.1 }, action: { choice: "stuck", probabilities: { stuck: 0.95 } } } };
      return { answers: { done: { noul: 0.1 }, action: { choice: "click", probabilities: { click: 0.9 } }, click_target: { choice: id, probabilities: { [id]: 0.9 } } } };
    };
    const out = await drive({ page: () => page, actions: navActions(), ask, goal: "make something happen",
      control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.deepEqual(offered, [true, true, false, false], out.reason);
    assert.match(out.history.join("\n"), /did not react/);
  });

  it("takes a box off the options once the run flipped it on, off and on again", { skip: missing }, async () => {
    await page.goto("http://shop.test/filter");
    const offered = [];
    const ask = async (body) => {
      const box = idOf(body, "Hand Saw");
      offered.push(Boolean(box && body.questions.click_target?.criteria?.[box]));
      if (!box || !body.questions.click_target?.criteria?.[box]) {
        return { answers: { done: { noul: 0.1 }, action: { choice: "stuck", probabilities: { stuck: 0.95 } } } };
      }
      return { answers: { done: { noul: 0.1 }, last_ok: { noul: 0.9 }, action: { choice: "click", probabilities: { click: 0.9 } },
        click_target: { choice: box, probabilities: { [box]: 0.9 } } } };
    };
    const out = await drive({ page: () => page, actions: navActions(), ask, goal: "show only hand saws",
      control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.deepEqual(offered, [true, true, true, false, false], out.reason);
    assert.equal(await page.isChecked("input"), true);
  });

  const GOAL = "1) Add the hammer to the cart. 2) Add the pliers to the cart. 3) Place the order.";
  const shopExecutor = ({ flagsCommit }) => async (body) => {
    const url = body.state.page.url;
    const q = body.questions;
    const base = { done: { noul: url.endsWith("/done") ? 0.3 : 0.05 }, final_outcome: { noul: url.endsWith("/done") ? 0.95 : 0.02 },
      last_ok: { noul: 0.9 } };
    if (q["part:1"]) base["part:1"] = { noul: url.endsWith("/cart") ? 0.95 : 0.1 };
    if (q["part:2"]) base["part:2"] = { noul: 0.05 };
    if (q["part:3"]) base["part:3"] = { noul: url.endsWith("/done") ? 0.9 : 0.05 };
    if (url.endsWith("/cart")) {
      const id = idOf(body, "Place order");
      return { answers: { ...base, action: { choice: "click", probabilities: { click: 0.9, back: 0.1 } },
        click_target: { choice: id, probabilities: { [id]: 0.9 } },
        commit_target: flagsCommit ? { choice: id, probabilities: { [id]: 0.9 } } : { choice: "none", probabilities: { none: 0.9 } } } };
    }
    if (url.endsWith("/done")) {
      return { answers: { ...base, action: { choice: "back", probabilities: { back: 0.8, click: 0.2 } } } };
    }
    const id = idOf(body, "Cart");
    return { answers: { ...base, action: { choice: "click", probabilities: { click: 0.9 } }, click_target: { choice: id, probabilities: { [id]: 0.9 } } } };
  };

  it("does not place the order while an earlier part has no proof, and hands it back to the agent", { skip: missing }, async () => {
    await page.goto("http://shop.test/");
    const events = [];
    const out = await drive({ page: () => page, actions: navActions(), ask: shopExecutor({ flagsCommit: true }), goal: GOAL,
      control: { stop: false }, emit: (e) => events.push(e), settle: async () => {} });
    assert.equal(out.result, "stuck", out.reason);
    assert.match(out.reason, /part 2/);
    assert.ok(!page.url().endsWith("/done"), "the order was placed with the pliers missing");
    assert.ok(events.some((e) => e.state === "nudged" && e.why === "commit"));
    assert.ok(events.some((e) => e.state === "parts" && e.parts[0].done && !e.parts[1].done));
    assert.equal(out.parts[0].done, true);
    assert.match(out.parts[0].proof, /Cart/);
  });

  it("asks the agent before the final click when a part has no proof, and clicks once it confirms", { skip: missing }, async () => {
    await page.goto("http://shop.test/");
    const pauses = [];
    const ask = async (body) => {
      if (body.state.page.url.endsWith("/done")) return { answers: { done: { noul: 0.97 }, final_outcome: { noul: 0.95 }, action: { choice: "done", probabilities: { done: 1 } } } };
      return shopExecutor({ flagsCommit: true })(body);
    };
    const out = await drive({ page: () => page, actions: navActions(), ask, goal: GOAL,
      pause: async (req) => { pauses.push(req); return { partOk: true }; },
      control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "done", out.reason);
    assert.ok(page.url().endsWith("/done"), "the order was not placed after the agent confirmed");
    const commit = pauses.find((p) => p.kind === "commit");
    assert.deepEqual(commit.parts.map((p) => p.n), [2]);
    assert.match(commit.target, /Place order/);
    assert.match(pauseReport(commit), /[Tt]he executor is about to make the flow final .* these parts have no proof yet: 2\) Add the pliers/);
    assert.match(out.parts[1].proof, /the tester confirmed it before the final click/);
  });

  it("lets through a click the first unproven part names, even when the executor flags it as final", { skip: missing }, async () => {
    await page.goto("http://shop.test/rm");
    const events = [];
    const ask = async (body) => {
      const id = idOf(body, "Remove");
      if (!id) return { answers: { done: { noul: 0.1 }, action: { choice: "stuck", probabilities: { stuck: 0.9 } } } };
      return { answers: { done: { noul: 0.05 }, "part:1": { noul: 0.05 }, "part:2": { noul: 0.05 }, part: { choice: "part1", probabilities: { part1: 0.95, part2: 0.05 } },
        action: { choice: "click", probabilities: { click: 0.9 } }, click_target: { choice: id, probabilities: { [id]: 0.95 } },
        commit_target: { choice: id, probabilities: { [id]: 0.6, none: 0.4 } } } };
    };
    await drive({ page: () => page, actions: navActions(), ask, goal: "1) Remove the checkbox 2) Type hello in the text field",
      control: { stop: false }, emit: (e) => events.push(e), settle: async () => {} });
    assert.equal(await page.textContent("p"), "It is gone!");
    assert.ok(!events.some((e) => e.state === "nudged" && e.why === "commit"), "the part's own button was held as a final click");
  });

  it("ends as incomplete when the flow reached its end with a part missing, instead of starting over", { skip: missing }, async () => {
    await page.goto("http://shop.test/");
    const out = await drive({ page: () => page, actions: navActions(), ask: shopExecutor({ flagsCommit: false }), goal: GOAL,
      control: { stop: false }, emit: () => {}, settle: async () => {} });
    assert.equal(out.result, "incomplete", out.reason);
    assert.ok(page.url().endsWith("/done"), "it went back after the order");
    const text = report(out);
    assert.match(text, /part 2: no proof yet/);
    assert.match(text, /do not run the executor again on this take/);
  });

  it("goes on with the same goal when the agent coaches it, and asks for the person after three rounds", { skip: missing }, async () => {
    await page.goto("http://shop.test/p");
    const asked = [];
    const ask = async (body) => {
      asked.push(body);
      return { answers: { done: { noul: 0.1 }, action: { choice: "stuck", probabilities: { stuck: 0.9 } } } };
    };
    const s = { take: {}, page };
    const h = driveHandlers({ requireSession: () => s, actions: navActions, ask, settle: async () => {} });
    const first = (await h.browser_drive({ session_id: "c", goal: "buy the hammer", values: { QTY: "3" } })).content[0].text;
    assert.match(first, /Stopped at: http:\/\/shop\.test\/p\n/);
    assert.match(first, /Round 1 of 3/);

    const second = (await h.browser_drive({ session_id: "c", hint: "the field caps at 1: take the next product" })).content[0].text;
    assert.match(second, /Round 2 of 3/);
    assert.equal(asked.at(-1).state.goal, "buy the hammer");
    assert.deepEqual(asked.at(-1).state.coach_notes, ["the field caps at 1: take the next product"]);
    assert.equal(asked.at(-1).state.provided_values.QTY, "3", "the values did not carry over");

    await h.browser_drive({ session_id: "c", hint: "use the search box" });
    assert.equal(asked.at(-1).state.coach_notes.length, 2, "an earlier hint was dropped");
    const third = (await h.browser_drive({ session_id: "c", hint: "sort by price" })).content[0].text;
    assert.match(third, /coaching did not get the executor through/);

    let unsure = true;
    const askOnce = async (body) => {
      asked.push(body);
      if (unsure && body.questions.action.criteria.ask) {
        unsure = false;
        return { answers: { done: { noul: 0.1 }, action: { choice: "ask", probabilities: { ask: 0.8, stuck: 0.2 } } } };
      }
      return { answers: { done: { noul: 0.97 }, action: { choice: "done", probabilities: { done: 1 } } } };
    };
    const h3 = driveHandlers({ requireSession: () => s, actions: navActions, ask: askOnce, settle: async () => {}, context: async () => ({ run: "rec rec-3" }) });
    const waiting = (await h3.browser_drive({ session_id: "e", goals: [{ do: "open the hammer", done_when: "the product page" }] })).content[0].text;
    assert.match(waiting, /[Tt]he executor is not sure what to do and waits for you at/);
    assert.match(waiting, /part 1 \(1\) open the hammer\)/);
    const resumed = (await h3.browser_drive({ session_id: "e", hint: "it is already open" })).content[0].text;
    assert.match(resumed, /^[Tt]he executor /);
    assert.doesNotMatch(resumed, /waits for you/);
    assert.deepEqual(asked.at(-1).state.coach_notes, ["it is already open"]);

    const h2 = driveHandlers({ requireSession: () => s, actions: navActions, ask, settle: async () => {}, context: async () => ({ run: "rec rec-1" }) });
    await h2.browser_drive({ session_id: "d1", goal: "buy the hammer", hint: "first hint" });
    const other = (await h2.browser_drive({ session_id: "d2", goal: "buy the hammer" })).content[0].text;
    assert.match(other, /Round 2 of 3/, "a new browser started the rounds over");
    assert.deepEqual(asked.at(-1).state.coach_notes, ["first hint"]);

    const fresh = (await h.browser_drive({ session_id: "c", goal: "log out" })).content[0].text;
    assert.match(fresh, /Round 1 of 3/, "a new goal starts its own rounds");
    assert.equal(asked.at(-1).state.coach_notes, undefined, "hints of another goal reached the executor");
  });
});

describe("browser_drive tool", () => {
  it("needs a take and a goal", async () => {
    const s = { take: null, page: {} };
    const h = driveHandlers({ requireSession: () => s, actions: () => ({}), ask: async () => ({}) });
    await assert.rejects(() => h.browser_drive({ session_id: "x", goal: "a" }), /evidence_start/);
    s.take = {};
    await assert.rejects(() => h.browser_drive({ session_id: "x" }), /needs a goal/);
    assert.match((await h.browser_drive({ session_id: "x", stop: true })).content[0].text, /not running/);
  });
});

describe("drive: observe", async () => {
  const missing = await chromiumMissing();
  it("names fields by their label and hides a password's value", { skip: missing }, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(PAGE);
      await page.fill("#pw", "hunter2");
      const obs = await observe(page);
      const pw = obs.elements.find((e) => e.name === "Password");
      assert.equal(pw.value, "•••");
      assert.equal(pw.kind, "fill");
      assert.ok(obs.elements.some((e) => e.role === "button" && e.name === "Sign in"));

      await page.setContent('<form><input type="checkbox"> checkbox 1<br><input type="checkbox" checked> checkbox 2</form>');
      assert.deepEqual((await observe(page)).elements.map((e) => e.name), ["checkbox 1", "checkbox 2"]);

      await page.setContent(`<div aria-hidden="true"><button>Ghost</button></div><button id="under">Under</button>
        <div style="position:fixed;inset:0 0 auto 0;height:60px;background:#fff">Cookie bar</div>
        <button style="position:absolute;top:10px;left:10px">On top</button><div style="opacity:0"><button>Clear</button></div>`);
      const names = (await observe(page)).elements.map((e) => `${e.name}${e.states.includes("covered") ? "*" : ""}`);
      assert.deepEqual(names, ["Under*", "On top"], "the cookie bar covers Under; the button painted after it does not");
      await page.setContent('<button>Behind</button><div role="dialog" aria-modal="true"><button>Accept</button></div>');
      assert.deepEqual((await observe(page)).elements.map((e) => e.name), ["Accept"]);
      await page.setContent(`<table><tr><th>Last Name</th></tr><tr><td>Bach</td></tr></table>
        <div style="cursor:pointer">Chip</div><div role="button" style="cursor:default"><span style="cursor:pointer">Go</span></div>`);
      assert.deepEqual((await observe(page)).elements.map((e) => `${e.role}:${e.name}`), ["columnheader:Last Name", "clickable:Chip", "button:Go"]);
      await page.setContent(`<p>Shown</p><p style="opacity:0">Faded</p><p style="position:absolute;left:-9999px">Away</p><p style="width:0;overflow:hidden">Thin</p>
        <form><label>Amount to be Deposited</label><input type="number"><button>Deposit</button></form><nav><button>Deposit</button><button>Withdrawl</button></nav>`);
      const seen = await observe(page);
      assert.match(seen.text, /Shown/);
      assert.doesNotMatch(seen.text, /Faded|Away|Thin/);
      assert.match(seen.elements.find((e) => e.name === "Deposit" && e.near?.includes("Amount"))?.near ?? "", /Amount to be Deposited/);
      await page.setContent(`<div role="tree"><div role="treeitem" aria-expanded="false"><span class="tree-switcher" style="cursor:pointer;display:inline-block;width:12px;height:12px"></span><span role="checkbox" aria-checked="false" aria-label="Select Home"></span><span>Home</span></div></div>`);
      assert.ok((await observe(page)).elements.some((e) => e.name === "Expand Home"), "a tree node's arrow is offered by what it opens");
      await page.setContent("<table><tr><th>Name</th><th>Due</th></tr><tr><td>Doe</td><td>$100.00</td></tr><tr><td>Bach</td><td>$51.00</td></tr></table>");
      assert.match((await observe(page)).text, /Name \| Due \|\| Doe \| \$100\.00 \|\| Bach \| \$51\.00/, "rows and cells told apart");
      await page.setContent('<p><span style="display:contents">Total due 150</span></p>');
      assert.match((await observe(page)).text, /Total due 150/, "a display:contents box shows through its parent");
      await page.setContent(`<header style="height:60px">Top</header><main style="height:calc(100vh - 60px);overflow:auto">${"<p>row</p>".repeat(200)}</main><footer style="height:60px">Foot</footer>`);
      assert.equal(await page.evaluate(scrollMain, { smooth: false }), true);
      assert.ok(await page.evaluate(() => document.querySelector("main").scrollTop > 0));
      await page.setContent(`<h1>Chapter</h1><div id="s" style="height:300px;overflow:auto">${Array.from({ length: 300 }, (_, i) => `<p>line ${i + 1} text here</p>`).join("")}</div>`);
      assert.doesNotMatch((await observe(page)).text, /line 290 /);
      const o1 = await observe(page);
      assert.equal(o1.canScroll, true);
      await page.evaluate(() => { document.getElementById("s").scrollTop = 1e6; });
      const o2 = await observe(page);
      assert.match(o2.text, /^Chapter/);
      assert.match(o2.text, /line 300 text/);
      assert.equal(o2.canScroll, false);
      await page.setContent('<button>Behind</button><dialog><button>Send</button></dialog><script>document.querySelector("dialog").show()</script>');
      assert.deepEqual((await observe(page)).elements.map((e) => e.name), ["Behind", "Send"]);
      await page.setContent(`<div style="position:relative"><input id="em" style="height:40px"><label for="em" style="position:absolute;left:0;top:10px">Email</label></div>
        <input type="checkbox"><!--ng--> checkbox 1`);
      const els = (await observe(page)).elements;
      assert.ok(!els[0].states.includes("covered"), "its own label covers the field");
      assert.equal(els[1].name, "checkbox 1");
      await page.setContent(`<div><div>Select Value</div><div class="css-control"><div class="css-1jqq78o-placeholder">Select Option</div><input id="react-select-2-input"></div></div>
        <div><div>Select One</div><div class="css-control"><input id="react-select-3-input"></div></div>`);
      assert.deepEqual((await observe(page)).elements.map((e) => e.name), ["Select Value", "Select One"]);

      const long = "Testing the contact form of the demo store, please ignore this message.";
      await page.setContent(`<label>Message <textarea>${long}</textarea></label>`);
      const [msg] = (await observe(page)).elements;
      assert.equal(msg.value, long);
      assert.match(describeEl(msg), /value="Testing the contact form of the demo store, please ignore th…"/);

      await page.setContent('<a data-test="nav-cart" class="nav-link" href="/checkout"><i class="fa fa-shopping-cart"></i><span class="badge">3</span></a>');
      const cart = (await observe(page)).elements[0];
      assert.equal(cart.name, "3");
      assert.match(cart.marked, /cart/);
      assert.ok(!/nav|fa\b/.test(cart.marked), cart.marked);
    } finally {
      await browser.close();
    }
  });

  it("takes as the page's answer only the messages the action brought, and waits out its loading", { skip: missing }, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`<div role="status" id="promo">Enjoyed testing this app?</div><button id="go">Go</button><p id="out"></p>
        <script>document.getElementById("go").onclick = () => {
          const promo = document.getElementById("promo"); promo.textContent = ""; promo.textContent = "Enjoyed testing this app?";
          const out = document.getElementById("out"); out.textContent = "Loading...";
          setTimeout(() => { out.textContent = "Hello World!"; document.body.insertAdjacentHTML("beforeend", '<div role="alert">Saved</div>'); }, 1500);
        };</script>`);
      await watchMessages(page);
      await page.click("#go");
      await settle(page);
      assert.equal(await page.textContent("#out"), "Hello World!", "settle waited for the loading text to go");
      assert.deepEqual(await readMessages(page), ["Saved"]);

      await page.setContent(`<p class="invalid-feedback" style="display:none">Please enter an email</p><div id="a"></div><button id="go">Go</button>
        <script>document.getElementById("go").onclick = () => {
          document.querySelector("p").style.display = "block";
          document.getElementById("a").innerHTML = '<div role="alert">Invalid password</div>';
        };</script>`);
      await watchMessages(page);
      await page.click("#go");
      assert.deepEqual((await readMessages(page)).sort(), ["Invalid password", "Please enter an email"]);
      await watchMessages(page);
      await page.click("#go");
      assert.deepEqual(await readMessages(page), ["Invalid password"], "a second, identical alert is the answer to the retry");

      await page.setContent('<button id="dead">Dead</button><button id="live" onclick="this.textContent=\'Done\'">Live</button>');
      await watchMessages(page);
      await page.evaluate(() => document.body.append(document.createElement("octopus-cinema")));
      await page.click("#dead");
      assert.equal(await domMoved(page), false);
      await watchMessages(page);
      await page.click("#live");
      assert.equal(await domMoved(page), true);
    } finally {
      await browser.close();
    }
  });

  it("sees controls a web component keeps in its shadow root, and clicks them", { skip: missing }, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`<x-tab href="/old">Old orders</x-tab><x-tab href="/new" selected>New orders</x-tab>
        <x-item>Order 12</x-item><x-field label="Search"></x-field><p id="out"></p>
        <script>
          customElements.define("x-tab", class extends HTMLElement { connectedCallback() {
            const a = document.createElement("a"); a.href = this.getAttribute("href"); a.append(document.createElement("slot"));
            if (this.hasAttribute("selected")) a.setAttribute("aria-selected", "true");
            a.onclick = (e) => { e.preventDefault(); document.getElementById("out").textContent = "opened " + this.textContent; };
            this.attachShadow({ mode: "open" }).append(a); } });
          customElements.define("x-item", class extends HTMLElement { connectedCallback() {
            const b = document.createElement("button"); b.append(document.createElement("slot"));
            this.attachShadow({ mode: "open" }).append(b); } });
          customElements.define("x-field", class extends HTMLElement { connectedCallback() {
            this.attachShadow({ mode: "open" }).append(document.createElement("input")); } });
        </script>`);
      const obs = await observe(page);
      const old = obs.elements.find((e) => e.name === "Old orders");
      assert.equal(old?.role, "link", JSON.stringify(obs.elements));
      assert.deepEqual(obs.elements.find((e) => e.name === "New orders").states, ["selected"]);
      assert.equal(obs.elements.find((e) => e.name === "Order 12")?.role, "button");
      const field = obs.elements.find((e) => e.name === "Search");
      assert.equal(field?.kind, "fill", "the field inside the shadow root is the one to type into");
      await page.locator(`[data-thulu-id="${old.id}"]`).click();
      assert.equal(await page.textContent("#out"), "opened Old orders");
      await page.locator(`[data-thulu-id="${field.id}"]`).fill("hammer");
    } finally {
      await browser.close();
    }
  });
});

const STORE = `<!doctype html><html><body>
<h1>Thor Hammer</h1>
<label>Quantity <input id="qty" type="number" value="1"></label>
<button id="add">Add to cart</button>
<div id="toasts" aria-live="polite"></div>
<script>
  const q = document.getElementById("qty");
  q.addEventListener("input", () => { if (Number(q.value) > 1) q.value = "1"; });
  document.getElementById("add").addEventListener("click", async () => {
    await fetch("/api/cart", { method: "POST" }).catch(() => {});
    const t = document.createElement("div");
    t.setAttribute("role", "alert");
    t.textContent = "Only one Thor Hammer per customer";
    document.getElementById("toasts").append(t);
    setTimeout(() => t.remove(), 300);
  });
</script></body></html>`;

describe("drive: feedback", async () => {
  const missing = await chromiumMissing();
  it("tells the executor what the page answered: a capped field, a toast that vanished and a refused request", { skip: missing }, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.route("**/store", (r) => r.fulfill({ contentType: "text/html", body: STORE }));
      await page.route("**/api/cart", (r) => r.fulfill({ status: 422, contentType: "application/json", body: '{"error":"limit 1"}' }));
      await page.goto("http://shop.test/store");
      const asked = [];
      const ask = async (body) => {
        asked.push(body);
        const id = (name) => body.state.interactive_elements.find((l) => l.includes(`"${name}`))?.split(":")[0];
        const n = asked.length;
        if (n === 1) {
          return { answers: { done: { noul: 0.1 }, action: { choice: "fill", probabilities: { fill: 0.9, click: 0.1 } },
            "bind:QTY": { choice: id("Quantity"), probabilities: { [id("Quantity")]: 0.9 } } } };
        }
        if (n === 2) {
          return { answers: { done: { noul: 0.1 }, action: { choice: "click", probabilities: { click: 0.9 } },
            click_target: { choice: id("Add to cart"), probabilities: { [id("Add to cart")]: 0.9 } },
            "bind:QTY": { choice: "none", probabilities: { none: 0.9 } } } };
        }
        return { answers: { done: { noul: 0.1 }, action: { choice: "stuck", probabilities: { stuck: 0.9 } } } };
      };
      const actions = {
        click: (sel) => page.click(sel),
        fill: async (sel, v) => { await page.fill(sel, ""); await page.locator(sel).pressSequentially(v.text); },
        select: async () => {}, press: async () => {}, scroll: async () => {}, navigate: async () => {},
      };
      const events = [];
      const out = await drive({ page: () => page, actions, ask, goal: "Add 3 to the cart", values: { QTY: "3" },
        control: { stop: false }, emit: (e) => events.push(e) });
      assert.equal(out.result, "stuck", out.reason);
      const history = asked[2].state.history.join("\n");
      assert.match(history, /field e\d+ shows "1", not "3"/);
      assert.match(history, /page showed: "Only one Thor Hammer per customer"/);
      assert.match(history, /server refused: POST \/api\/cart 422 \{"error":"limit 1"\}/);
      const acted = events.filter((e) => e.state === "acted");
      assert.deepEqual(acted[1].refused, ["POST /api/cart 422"]);
      assert.equal(acted[0].kept[0].shows, "1");
    } finally {
      await browser.close();
    }
  });
});
