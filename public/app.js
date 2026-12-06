const stateBadge = document.querySelector("#run-state");
const runLabel = document.querySelector("#run-label");
const timeline = document.querySelector("#timeline");
const labels = document.querySelector("#labels");

const STATE_COPY = {
  live: "Independent read-back matched the submitted evidence.",
  mocked: "Local fixture only; no chain or live-service claim.",
  pending: "Submission is pending; not consensus or confirmation.",
  stale: "Previously observed data is stale; not current live state.",
  unavailable: "Dependency or credentials unavailable; no live claim.",
  reset: "A reset starts a new hash chain; it does not continue old evidence.",
  observed: "Mirror observation matched the canonical evidence envelope.",
  resolved: "Independent ENS read-back matched the submitted record.",
};

function badgeClass(value) {
  if (["live", "observed", "resolved"].includes(value)) return "live";
  if (["fixture", "mocked"].includes(value)) return "fixture";
  if (value === "pending") return "pending";
  if (["stale", "reset"].includes(value)) return "stale";
  return "unavailable";
}

function setBadge(node, value) {
  node.textContent = value;
  node.className = `badge ${badgeClass(value)}`;
}

async function getJson(path) {
  const response = await fetch(path, {
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(`${path} returned ${response.status}`);
  return response.json();
}

function textElement(tag, text, className = null) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function hashLine(text) {
  const node = textElement(
    "p",
    text.length > 34 ? `${text.slice(0, 34)}\u2026` : text,
    "mono",
  );
  node.title = text;
  return node;
}

function stateBadgeNode(value) {
  const badge = textElement("span", value, `badge ${badgeClass(value)}`);
  badge.title = STATE_COPY[value] || STATE_COPY.unavailable;
  return badge;
}

function explorerLink(url, text) {
  if (!url) return null;
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = text;
  return link;
}

function renderHero(run) {
  const title = document.querySelector("#overview-title");
  const copy = document.querySelector(".hero-copy");
  if (!title || !copy) return;
  if (run.live && !run.fixture) {
    title.textContent =
      "Live testnet run — real payment, real report, real evidence";
    copy.textContent =
      "This run executed on public test networks: a real Hedera payment, a real SaucerSwap pool report, and evidence published to HCS. The counterparty is builder-controlled, so revenue evidence is development-only — rows are labeled per source and a label is never upgraded without observed proof.";
  } else {
    title.textContent =
      "Fixture projection — nothing here is a live chain execution";
    copy.textContent =
      "Every value on this page comes from a local fixture unless its row carries independent read-back evidence. Rows are labeled per source; a label is never upgraded without observed proof.";
  }
}

async function renderRun() {
  const run = await getJson("/v1/runs/latest");
  renderHero(run);
  setBadge(
    stateBadge,
    run.fixture ? "fixture" : run.live ? "live" : "unavailable",
  );
  runLabel.textContent = run.source_state.label;
  timeline.replaceChildren(
    ...run.timeline.map((item) => {
      const li = document.createElement("li");
      const body = document.createElement("div");
      body.append(
        textElement("strong", item.key),
        textElement("p", item.label, "muted"),
      );
      li.append(body, stateBadgeNode(item.state));
      return li;
    }),
  );
  renderEvidence(run);
  labels.replaceChildren(
    ...Object.entries(run.live_mock_map).map(([key, value]) => {
      const li = document.createElement("li");
      li.append(textElement("span", key), stateBadgeNode(value));
      return li;
    }),
  );
}

async function renderAgents() {
  const projection = await getJson("/v1/agents");
  setBadge(document.querySelector("#agents-state"), projection.source_state);
  const records = document.querySelector("#agent-records");
  const rows = projection.agents.flatMap((agent) =>
    agent.records.length
      ? agent.records.map((record) => ({ agent, record }))
      : [{ agent, record: null }],
  );
  if (!rows.length) {
    const li = document.createElement("li");
    li.textContent = "Identity records unavailable — no live ENS claim.";
    records.replaceChildren(li);
    return;
  }
  records.replaceChildren(
    ...rows.map(({ agent, record }) => {
      const li = document.createElement("li");
      li.tabIndex = 0;
      const body = document.createElement("div");
      body.append(
        textElement(
          "strong",
          `${agent.name} ${record ? record.record_key : "identity"}`,
        ),
        textElement(
          "p",
          `${agent.identity_type} · ${agent.network} · ${agent.endpoint || record?.record_value || "no endpoint published"}`,
          "muted",
        ),
      );
      if (record) {
        body.append(hashLine(`digest ${record.value_digest}`));
      }
      li.append(
        body,
        stateBadgeNode(record ? record.readback_status : agent.status),
      );
      return li;
    }),
  );
}

function evidenceSummary(events) {
  if (!events.length) return "unavailable";
  if (events.some((event) => ["invalid", "reset"].includes(event.state)))
    return "reset";
  if (events.some((event) => event.state === "stale")) return "stale";
  if (events.every((event) => event.state === "observed")) return "observed";
  return "pending";
}

function renderEvidence(run) {
  const events = run.evidence || [];
  setBadge(document.querySelector("#evidence-state"), evidenceSummary(events));
  const list = document.querySelector("#evidence-list");
  if (!events.length) {
    const li = document.createElement("li");
    li.textContent =
      "Evidence unavailable — no HCS publication or observation is claimed.";
    list.replaceChildren(li);
    return;
  }
  list.replaceChildren(
    ...events.map((event) => {
      const li = document.createElement("li");
      li.tabIndex = 0;
      const body = document.createElement("div");
      body.append(
        textElement(
          "strong",
          event.sequence_number != null
            ? `${event.event_type || "event"} · sequence ${event.sequence_number}`
            : event.event_type || "event",
        ),
        hashLine(`hash ${event.event_hash || "missing"}`),
      );
      const links = document.createElement("p");
      links.className = "evidence-links";
      const topic = explorerLink(event.topic_explorer_url, "Topic");
      const tx = explorerLink(event.explorer_url, "Transaction");
      for (const link of [topic, tx].filter(Boolean)) {
        links.append(link, " ");
      }
      if (!links.children.length)
        links.textContent = "No public explorer reference yet.";
      body.append(links);
      li.append(body, stateBadgeNode(event.state));
      return li;
    }),
  );
  document.querySelector("#copy-evidence").onclick = async () => {
    const first = events.find((event) => event.event_hash);
    const announcement = document.querySelector("#copy-announcement");
    if (!first) {
      announcement.textContent = "No evidence hash is available to copy";
      return;
    }
    let copied = false;
    try {
      await Promise.race([
        navigator.clipboard.writeText(first.event_hash),
        new Promise((resolve, reject) =>
          setTimeout(() => reject(new Error("clipboard timeout")), 500),
        ),
      ]);
      copied = true;
    } catch {
      const scratch = document.createElement("textarea");
      scratch.value = first.event_hash;
      scratch.className = "sr-only";
      document.body.append(scratch);
      scratch.select();
      copied = document.execCommand("copy");
      scratch.remove();
    }
    announcement.textContent = copied
      ? "Evidence hash copied"
      : "Copy unavailable; evidence hash remains visible for manual selection";
  };
}

async function renderPolicy() {
  const policy = await getJson("/v1/policy");
  document.querySelector("#policy-valid").textContent = String(policy.valid);
  document.querySelector("#policy-hash").textContent = policy.sha256;
  document.querySelector("#policy-source").textContent = policy.source;
}

function renderStateLegend() {
  document.querySelector("#state-legend").replaceChildren(
    ...["live", "mocked", "pending", "stale", "unavailable", "reset"].map(
      (state) => {
        const li = document.createElement("li");
        li.append(
          stateBadgeNode(state),
          textElement("span", STATE_COPY[state], "legend-copy"),
        );
        return li;
      },
    ),
  );
}

renderStateLegend();
Promise.all([renderRun(), renderAgents(), renderPolicy()]).catch((error) => {
  setBadge(stateBadge, "unavailable");
  runLabel.textContent = `Fixture API unavailable: ${error.message}`;
});
