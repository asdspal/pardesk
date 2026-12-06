const stateBadge = document.querySelector("#run-state");
const runLabel = document.querySelector("#run-label");
const timeline = document.querySelector("#timeline");
const labels = document.querySelector("#labels");

function badgeClass(value) {
  if (value === "live") return "live";
  if (value === "fixture" || value === "mocked") return "fixture";
  return "unavailable";
}

async function getJson(path) {
  const response = await fetch(path, {
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(`${path} returned ${response.status}`);
  return response.json();
}

async function renderRun() {
  const run = await getJson("/v1/runs/latest");
  stateBadge.textContent = run.fixture ? "fixture" : "unknown";
  stateBadge.className = `badge ${badgeClass(run.fixture ? "fixture" : "unknown")}`;
  runLabel.textContent = run.source_state.label;
  timeline.replaceChildren(
    ...run.timeline.map((item) => {
      const li = document.createElement("li");
      const body = document.createElement("div");
      const title = document.createElement("strong");
      const detail = document.createElement("p");
      title.textContent = `${item.key} — ${item.state}`;
      detail.textContent = item.label;
      detail.className = "muted";
      body.append(title, detail);
      li.append(body);
      return li;
    }),
  );
  labels.replaceChildren(
    ...Object.entries(run.live_mock_map).map(([key, value]) => {
      const li = document.createElement("li");
      const name = document.createElement("span");
      const badge = document.createElement("span");
      name.textContent = key;
      badge.textContent = value;
      badge.className = `badge ${badgeClass(value)}`;
      li.append(name, badge);
      return li;
    }),
  );
}

async function renderPolicy() {
  const policy = await getJson("/v1/policy");
  document.querySelector("#policy-valid").textContent = String(policy.valid);
  document.querySelector("#policy-hash").textContent = policy.sha256;
  document.querySelector("#policy-source").textContent = policy.source;
}

Promise.all([renderRun(), renderPolicy()]).catch((error) => {
  stateBadge.textContent = "unavailable";
  stateBadge.className = "badge unavailable";
  runLabel.textContent = `Fixture API unavailable: ${error.message}`;
});
