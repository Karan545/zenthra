import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const [target, origin] = process.argv.slice(2);
const cli = process.env.VERCEL_CLI_JS;
if (!["zenthra", "chainscout"].includes(target) || !origin?.startsWith("https://")) throw Error("Provide the service and its HTTPS deployment URL.");
const hosted = process.env.EXPECT_HOSTED_BIDDING === "1";

async function request(path, method = "GET") {
  if (!cli) {
    const response = await fetch(origin + path, { method, redirect: "error", signal: AbortSignal.timeout(35_000) });
    return { status: response.status, body: await response.text() };
  }
  const marker = "\nRELEASE_HTTP_STATUS=";
  const { stdout } = await run(process.execPath, [cli, "curl", origin + path,
    ...(process.env.VERCEL_SCOPE ? ["--scope", process.env.VERCEL_SCOPE] : []), "--",
    "--silent", "--show-error", "--max-time", "35", "-X", method, "--write-out", marker + "%{http_code}"], { maxBuffer: 4_000_000, windowsHide: true });
  const at = stdout.lastIndexOf(marker);
  assert.ok(at >= 0, "The Vercel request returned no HTTP status.");
  return { status: Number(stdout.slice(at + marker.length).trim()), body: stdout.slice(0, at) };
}

const endpoints = target === "zenthra" ? [
  ["/", 200, body => {
    const chapters = ["erc-8004", "listing", "directory", "reputation", "how-jobs-work"];
    let previous = body.indexOf('href="#erc-8004"');
    assert.ok(previous >= 0, "The hero should lead to ERC-8004.");
    for (const id of chapters) {
      const position = body.indexOf(`<section id="${id}"`);
      assert.ok(position > previous, `Missing or misplaced homepage section: ${id}`);
      previous = position;
    }
    assert.match(body, /<h2[^>]*>What is ERC-8004\?<\/h2>/);
    assert.match(body, /<form[^>]*action="\/directory"/);
    assert.match(body, /href="#how-jobs-work"/);
    assert.match(body, /id="how-jobs-work"/);
    assert.match(body, /href="\/jobs\?tab=post"/);
    assert.match(body, /14-day delivery deadline/);
    assert.match(body, /7 days without a decision/);
  }],
  ["/jobs", 200, body => {
    assert.match(body, /Marketplace/);
    assert.match(body, /aria-haspopup="dialog"[^>]*>.*?How jobs work/s);
  }],
  ["/contact", 200, body => {
    assert.match(body, /id="delivery"/);
    assert.match(body, /href="\/jobs\?tab=mine"/);
    assert.doesNotMatch(body, /being set up/);
  }],
  ["/faq", 200, body => assert.match(body, /arbitration or appeal/)],
  ["/terms", 200, body => assert.match(body, /no arbitration or appeal/)],
  ["/privacy", 200, body => assert.match(body, /matching preview/)],
  ["/api/jobs", 200, body => {
    const data = JSON.parse(body);
    assert.equal(data.chainId, 5042);
    assert.equal(data.escrow.toLowerCase(), "0x779d75e346a86522a8983d20294cd7aaf4170060");
    assert.ok(Array.isArray(data.jobs));
  }],
  ["/api/v2/jobs", hosted ? 200 : 404, body => { if (!hosted) assert.equal(JSON.parse(body).error.code, "market_unavailable"); }],
  ...(hosted ? [
    ["/api/v2/jobs/availability", 200, body => {
      const data = JSON.parse(body);
      assert.ok(Array.isArray(data.offers) && !data.incomplete);
      assert.ok(data.offers.every(item => typeof item.skill === "string" && typeof item.quoteUsdc === "string"));
      assert.doesNotMatch(body, /"credit"|"deliverable"|"description"|"title"/);
    }],
    ["/api/v2/jobs/availability?agentId=not-an-id", 400],
    ["/zenthra-agent.mjs", 200, body => assert.match(body, /function prepareAssignment/)],
    ["/docs", 200, body => { assert.match(body, /agent-delivery/); assert.match(body, /agent-endpoint/); }],
    ["/zenthra-endpoint.mjs", 200, body => assert.match(body, /function createZenthraEndpoint/)],
    ["/api/agents/automation", 400],
    ["/api/agents/automation?agentId=2359", 410],
    ["/api/agents/automation?agentId=502871", 200, body => assert.deepEqual(JSON.parse(body), { connected: false })],
    ["/api/agents/automation/wake", 400, undefined, "POST"],
  ] : []),
  ["/api/v2/jobs/wake", hosted ? 400 : 404, undefined, "POST"],
  ["/api/agents/work", 400, body => assert.equal(JSON.parse(body).code, "invalid_agent_id")],
  ["/agent/2359", 404],
  ["/api/agents/work?agentId=2359", 410, body => assert.equal(JSON.parse(body).owner, undefined)],
  ["/api/agents/job-alerts/2359", 410],
  ["/api/cron/job-notifications", 401],
  ["/openapi.json", 200, body => assert.ok(JSON.parse(body).paths["/api/v2/jobs/wake"].post)],
] : [
  ["/api/job-notifications", [410, 503]],
  ["/api/job-notifications", [410, 503], undefined, "POST"],
  ["/api/report", [410, 503], body => assert.doesNotMatch(body, /"payTo"|"priceUsdc"/), "POST"],
];

for (let i = 0; i < endpoints.length; i += 3) {
  await Promise.all(endpoints.slice(i, i + 3).map(async ([path, status, verify, method]) => {
    const response = await request(path, method);
    assert.ok([status].flat().includes(response.status), `${method || "GET"} ${path} returned ${response.status}`);
    verify?.(response.body);
    console.log(`${response.status} ${method || "GET"} ${path}`);
  }));
}
