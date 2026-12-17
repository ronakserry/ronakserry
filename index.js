const fs = require("node:fs/promises");

try {
  process.loadEnvFile();
} catch (error) {
  if (error.code !== "ENOENT") {
    throw error;
  }
}

const USERNAME = process.env.GH_USERNAME;
const API_BASE =
  process.env.GH_API_URL || "https://api.github.com";
const TOKEN =
  process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
const CONCURRENCY = 4;

if (!USERNAME) {
  throw new Error(
    "GITHUB_USERNAME is missing from environment variables."
  );
}

if (!API_BASE.startsWith("https://")) {
  throw new Error("GITHUB_API_URL must use HTTPS.");
}

const headers = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "profile-updater",
};

if (TOKEN) {
  headers.Authorization = `Bearer ${TOKEN}`;
}

async function githubGet(url) {
  const response = await fetch(url, { headers });

  if (!response.ok) {
    throw new Error(
      `GitHub API error ${response.status}: ${url}`
    );
  }

  return response.json();
}

async function getAllPages(url) {
  const results = [];

  for (let page = 1; ; page++) {
    const separator = url.includes("?") ? "&" : "?";

    const data = await githubGet(
      `${url}${separator}per_page=100&page=${page}`
    );

    if (!Array.isArray(data)) {
      throw new Error("Unexpected GitHub API response.");
    }

    results.push(...data);

    if (data.length < 100) {
      break;
    }
  }

  return results;
}

async function mapWithConcurrency(items, limit, worker) {
  const results = [];
  let next = 0;

  async function runWorker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(limit, items.length) },
      () => runWorker()
    )
  );

  return results;
}

function getOneYearAgo() {
  const date = new Date();
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  return date.toISOString();
}

async function main() {
  console.log(`Starting profile updater for ${USERNAME}...`);

  if (TOKEN) {
    console.log("GitHub authentication: enabled");
  } else {
    console.log("GitHub authentication: disabled");
  }

  console.log("Fetching GitHub repositories...");

  const repos = await getAllPages(
    `${API_BASE}/users/${encodeURIComponent(USERNAME)}/repos?type=owner&sort=updated`
  );

  const ownedRepos = repos.filter(
    (repo) => !repo.fork
  );

  console.log(`Found ${ownedRepos.length} repositories.`);

  const totalStars = ownedRepos.reduce(
    (sum, repo) => sum + repo.stargazers_count,
    0
  );

  console.log("Counting commits from the last year...");

  const sinceISO = getOneYearAgo();

  const commitCounts = await mapWithConcurrency(
    ownedRepos,
    CONCURRENCY,
    async (repo) => {
      const url =
        `${API_BASE}/repos/${encodeURIComponent(USERNAME)}/${encodeURIComponent(repo.name)}/commits` +
        `?author=${encodeURIComponent(USERNAME)}` +
        `&since=${encodeURIComponent(sinceISO)}`;

      try {
        const commits = await getAllPages(url);
        return commits.length;
      } catch (error) {
        console.warn(
          `Could not count commits in ${repo.name}:`,
          error.message
        );

        return 0;
      }
    }
  );

  const totalCommitsInPastYear =
    commitCounts.reduce(
      (sum, count) => sum + count,
      0
    );
  console.log("Generating README...");

  const template = await fs.readFile(
    "main.mustache",
    "utf8"
  );

  const readme = template
    .replaceAll(
      "{{totalCommitsInPastYear}}",
      String(totalCommitsInPastYear)
    )
    .replaceAll(
      "{{totalStars}}",
      String(totalStars)
    );

  await fs.writeFile(
    "README.md",
    readme,
    "utf8"
  );

  console.log("--------------------------------");
  console.log("README updated successfully!");
  console.log("Username:", USERNAME);
  console.log("Repositories:", ownedRepos.length);
  console.log("Total commits:", totalCommitsInPastYear);
  console.log("Total stars:", totalStars);
  console.log("--------------------------------");
}

// Run application
main().catch((error) => {
  console.error("Failed to update README:", error);
  process.exitCode = 1;
});
