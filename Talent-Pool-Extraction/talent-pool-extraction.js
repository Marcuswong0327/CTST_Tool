"use strict";

import { rowsObjectsToCsv, downloadCsvText } from "../utility/csvExport.js";

const TALENT_POOL_CSV_HEADERS = [
    "Role Type",
    "First Name",
    "Last Name",
    "FullName",
    "Duration 1",
    "Job Title 1",
    "Company 1",
    "Duration 2",
    "Job Title 2",
    "Company 2",
    "location",
    "salaryExpectation",
    "updatedStatus",
    "profileURL",
];

/**
 * Runs in the SEEK results tab (chrome.scripting.executeScript).
 * Selectors cover SEEK Talent Search patterns: data-testid profileListItem,
 * data-automation profile-list-item / location / salary / name hooks.
 */
function extractSeekTalentPoolFromDom() {
    const rows = [];

    function splitJobTitleCompany(careerRaw) {
        const s = (careerRaw || "").replace(/\s+/g, " ").trim();
        if (!s) return { jobTitle: "", company: "" };
        const parts = s.split(/\s+at\s+/i);
        if (parts.length < 2) return { jobTitle: s, company: "" };
        return {
            jobTitle: parts[0].trim(),
            company: parts.slice(1).join(" at ").trim(),
        };
    }

    function splitFirstLastName(full) {
        const s = (full || "").replace(/\s+/g, " ").trim();
        if (!s) return { firstName: "", lastName: "" };
        const i = s.indexOf(" ");
        if (i === -1) return { firstName: s, lastName: "" };
        return { firstName: s.slice(0, i).trim(), lastName: s.slice(i + 1).trim() };
    }

    function isValidCandidateProfileHref(href) {
        if (!href || typeof href !== "string") return false;
        const path = (() => {
            try {
                return new URL(href, window.location.origin).pathname;
            } catch {
                return href.split("?")[0].split("#")[0];
            }
        })();
        if (/talentsearch\/profiles\/search/i.test(path)) return false;
        if (/talentsearch\/profile\/search/i.test(path)) return false;
        if (/\/profiles\/?search$/i.test(path)) return false;
        if (/\/profile\/?search$/i.test(path)) return false;
        if (/talentsearch\/profile\/[^/]+/i.test(path)) return true;
        if (/talentsearch\/profiles\/[^/]+/i.test(path) && !/search$/i.test(path)) return true;
        return false;
    }

    function extractCandidateNameFromLink(anchor, card) {
        if (!anchor) return "";
        const direct = (anchor.textContent || "").replace(/\s+/g, " ").trim();
        if (direct.length > 0 && direct.length <= 80 && !/\bat\s+[A-Za-z]/i.test(direct)) {
            return cleanCandidateName(direct);
        }
        const inner =
            anchor.querySelector(
                "span:first-child, [class*='name' i], [data-testid*='name' i], [data-automation*='name' i], h2, h3, h4",
            ) || card.querySelector("[data-testid*='name' i], [data-automation*='name' i], [class*='candidateName' i]");
        if (inner) {
            const t = (inner.textContent || "").replace(/\s+/g, " ").trim();
            if (t && t.length <= 120) return cleanCandidateName(t);
        }
        return cleanCandidateName(direct);
    }

    function cleanCandidateName(raw) {
        if (!raw) return "";
        let s = String(raw).replace(/\s+/g, " ").trim();
        s = s.split(
            /\s*(Verified credentials|Verified|Add to pool|Updated today|Send job|Send message|Access profile|Download profile|May be approachable)/i,
        )[0].trim();
        s = s.replace(/_[a-z0-9]{5,}/gi, " ").replace(/\s+/g, " ").trim();
        if (s.length <= 70 && !/ at |AUD|annually|months?\)/i.test(s)) return s;
        const atJob = s.search(/\s+at\s+[A-Za-z0-9&]/i);
        if (atJob > 1 && atJob <= 100) return s.slice(0, atJob).trim();
        const dateR = s.search(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}\s*-/i);
        if (dateR > 1 && dateR <= 90) return s.slice(0, dateR).trim();
        const stuck = s.match(
            /^([A-Za-z][A-Za-z\s\-'.]*[A-Za-z])(?=(?:Junior|Senior|Lead|Principal|Chief|Graduate|Trainee|Project|Estimator|Manager|Coordinator|Engineer|Director|Analyst|Planner|Technician|Specialist|Designer|Architect|Surveyor|Supervisor|Buyer|Administrator|Executive|Assistant|Associate|Consultant|Developer|Officer|Representative|Intern|Partner|Head)\b)/i,
        );
        if (stuck) return stuck[1].replace(/\s+/g, " ").trim();
        return s.slice(0, 70).trim();
    }

    const monthYearRangeRegex =
        /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}\s*-\s*(Present|(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4})/i;

    const isVisible = (el) => {
        if (!el) return false;
        const s = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
    };

    /** First non-empty textContent from any matching element in card. */
    function firstTextInCard(card, selectorCsv) {
        const parts = selectorCsv.split(",").map((p) => p.trim()).filter(Boolean);
        for (const sel of parts) {
            try {
                const el = card.querySelector(sel);
                const t = el ? (el.textContent || "").replace(/\s+/g, " ").trim() : "";
                if (t) return t;
            } catch {
                /* invalid selector — skip */
            }
        }
        return "";
    }

    /**
     * SEEK shows relative text (e.g. "Updated 2 days ago"). Append a computed calendar date.
     * Vague "over a year" style copy → export as "over a year" only.
     */
    function formatUpdatedStatus(raw) {
        if (!raw || typeof raw !== "string") return "";
        const relDisplay = raw.replace(/\s+/g, " ").trim();
        const s = relDisplay;

        if (
            /^updated\s+(?:over\s+(?:a\s+)?year|more\s+than\s+a\s+year)\s+ago/i.test(s) ||
            /^updated\s+over\s+1\s+year\s+ago/i.test(s)
        ) {
            return "over a year";
        }

        const now = new Date();
        let target = null;

        if (/^updated\s+today\b/i.test(s)) {
            target = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        } else if (/^updated\s+yesterday\b/i.test(s)) {
            target = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
        } else {
            let m;
            if ((m = s.match(/^updated\s+(\d+)\s+days?\s+ago/i))) {
                const n = parseInt(m[1], 10);
                target = new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
            } else if ((m = s.match(/^updated\s+(\d+)\s+weeks?\s+ago/i))) {
                const n = parseInt(m[1], 10);
                target = new Date(now.getFullYear(), now.getMonth(), now.getDate() - n * 7);
            } else if ((m = s.match(/^updated\s+(?:over\s+)?(\d+)\s+months?\s+ago/i))) {
                const months = parseInt(m[1], 10);
                target = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
            } else if ((m = s.match(/^updated\s+(\d+)\s+years?\s+ago/i))) {
                const yrs = parseInt(m[1], 10);
                target = new Date(now.getFullYear() - yrs, now.getMonth(), now.getDate());
            } else if (/^updated\s+a\s+year\s+ago/i.test(s)) {
                target = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
            }
        }

        if (!target || Number.isNaN(target.getTime())) {
            return relDisplay;
        }

        const monthNames = [
            "January",
            "February",
            "March",
            "April",
            "May",
            "June",
            "July",
            "August",
            "September",
            "October",
            "November",
            "December",
        ];
        const day = target.getDate();
        const mon = monthNames[target.getMonth()];
        const year = target.getFullYear();
        const absPart = `${day} ${mon} ${year}`;
        const relPart = s.replace(/^updated\b/i, "Updated");
        return `${relPart} - ${absPart}`;
    }

    const stats = {
        profileListItemCount: 0,
        profileLinkCount: 0,
        cardRootsBuilt: 0,
    };

    const profileListSelectors = [
        "[data-testid='profileListItem']",
        "[data-testid*='profileListItem' i]",
        "[data-testid*='ProfileListItem' i]",
        "[data-automation='profile-list-item']",
        "[data-automation*='profile-list-item' i]",
        "[data-automation*='profileListItem' i]",
    ].join(", ");

    const listByTestId = Array.from(document.querySelectorAll(profileListSelectors));
    stats.profileListItemCount = listByTestId.length;

    const anchors = Array.from(
        document.querySelectorAll(
            "a[href*='/talentsearch/profile/'], a[href*='/talentsearch/profiles/'], a[href*='/talent/profile/']",
        ),
    ).filter((a) => isValidCandidateProfileHref(a.getAttribute("href") || ""));
    stats.profileLinkCount = anchors.length;

    const cardRoots = [];
    const rootSeen = new WeakSet();

    const addRoot = (el) => {
        if (!el || rootSeen.has(el)) return;
        rootSeen.add(el);
        cardRoots.push(el);
    };

    for (const el of listByTestId) {
        addRoot(el);
    }

    const cardRootClosestSelectors =
        "[data-testid='profileListItem'], [data-testid*='profileListItem' i], [data-testid*='ProfileListItem' i], [data-automation='profile-list-item'], [data-automation*='profile-list-item' i], [data-automation*='profileListItem' i]";

    for (const a of anchors) {
        const byTest = a.closest(cardRootClosestSelectors) || null;
        let card = byTest || a.closest("article") || a.closest("[role='listitem']") || a.closest("li");
        if (!card) {
            let p = a.parentElement;
            for (let d = 0; d < 14 && p; d += 1) {
                const len = (p.innerText || "").length;
                if (len > 120 && len < 12000) {
                    card = p;
                    break;
                }
                p = p.parentElement;
            }
        }
        if (card) addRoot(card);
    }

    stats.cardRootsBuilt = cardRoots.length;

    const cards = cardRoots.filter((el) => isVisible(el));

    const locationSelectors = [
        "[data-automation='location']",
        "[data-automation*='location' i]",
        "[data-testid='location']",
        "[data-testid*='location' i]",
        "[data-testid*='Location' i]",
        "[aria-label*='location' i]",
    ].join(", ");

    const salarySelectors = [
        "[data-automation='salary']",
        "[data-automation*='salary' i]",
        "[data-automation*='salaryExpectation' i]",
        "[data-testid='salary']",
        "[data-testid*='salary' i]",
        "[data-testid*='Salary' i]",
        "[aria-label*='salary' i]",
    ].join(", ");

    const nameFallbackSelectors = [
        "[data-testid='name']",
        "[data-testid*='candidate-name' i]",
        "[data-testid*='candidateName' i]",
        "[data-automation='candidate-name']",
        "[data-automation*='candidate-name' i]",
        "[data-automation*='candidateName' i]",
    ].join(", ");

    for (const card of cards) {
        if (!card) continue;

        const profileLinks = Array.from(
            card.querySelectorAll(
                "a[href*='/talentsearch/profile/'], a[href*='/talentsearch/profiles/'], a[href*='/talent/profile/']",
            ),
        ).filter((a) => isValidCandidateProfileHref(a.getAttribute("href") || ""));

        if (profileLinks.length === 0) continue;

        let profileLink = profileLinks[0] || null;
        let shortest = profileLink;
        let shortestLen = (shortest.textContent || "").length;
        for (const pl of profileLinks) {
            const len = (pl.textContent || "").length;
            if (len > 0 && len < shortestLen) {
                shortestLen = len;
                shortest = pl;
            }
        }
        if (shortestLen > 0 && shortestLen < 200) profileLink = shortest;

        const href = profileLink ? profileLink.getAttribute("href") || "" : "";
        if (!isValidCandidateProfileHref(href)) continue;

        let name = extractCandidateNameFromLink(profileLink, card);
        if (!name || name.length > 100) {
            name = firstTextInCard(card, nameFallbackSelectors);
            if (!name) {
                for (const sel of ["h1", "h2", "h3", "h4"]) {
                    const h = card.querySelector(sel);
                    const t = (h && (h.textContent || "").trim()) || "";
                    if (t.length > 1 && t.length < 100) {
                        name = cleanCandidateName(t);
                        break;
                    }
                }
            } else {
                name = cleanCandidateName(name);
            }
        }
        name = cleanCandidateName(name || "");

        let location = firstTextInCard(card, locationSelectors);
        let salary = firstTextInCard(card, salarySelectors);

        const cardText = card.innerText || card.textContent || "";
        const updatedMatch = cardText.match(/Updated\s+[^\n\r]+/i);
        const updatedStatus = formatUpdatedStatus(updatedMatch ? updatedMatch[0] : "");

        const rawLines = cardText
            .split(/\n+/)
            .map((line) => line.replace(/\s+/g, " ").trim())
            .filter(Boolean);

        const careerLines = rawLines.filter((line) => monthYearRangeRegex.test(line)).slice(0, 2);

        const parseCareerLine = (line) => {
            const d = line.match(
                /((Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}\s*-\s*(Present|(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4})\s*(\([^)]*\))?)/i,
            );
            if (!d) return { career: line || "", duration: "" };
            return {
                career: (line || "").replace(d[1], "").replace(/\s+/g, " ").trim(),
                duration: d[1].replace(/\s+/g, " ").trim(),
            };
        };

        const c1 = parseCareerLine(careerLines[0] || "");
        const c2 = parseCareerLine(careerLines[1] || "");

        const locationFromText =
            rawLines.find((line) =>
                /(NSW|VIC|QLD|WA|SA|TAS|ACT|NT|AU|MY)\b/i.test(line) &&
                /,/.test(line) &&
                !/Updated|Send job|Send message|Download profile|Access profile|Add to pool|Verified/i.test(line),
            ) || "";

        const salaryFromText =
            rawLines.find((line) => /(AUD|MYR|\$|annually|monthly|\+)/i.test(line)) || "";

        location = location || locationFromText;
        salary = salary || salaryFromText;

        if (!href || !isValidCandidateProfileHref(href)) continue;
        if (!name && !monthYearRangeRegex.test(cardText)) continue;

        const profileURL = href
            ? href.startsWith("http")
                ? href
                : `${window.location.origin}${href}`
            : "";

        const { firstName, lastName } = splitFirstLastName(name);
        const j1 = splitJobTitleCompany(c1.career);
        const j2 = splitJobTitleCompany(c2.career);

        rows.push({
            "Role Type": "",
            "First Name": firstName,
            "Last Name": lastName,
            FullName: name,
            "Duration 1": c1.duration,
            "Job Title 1": j1.jobTitle,
            "Company 1": j1.company,
            "Duration 2": c2.duration,
            "Job Title 2": j2.jobTitle,
            "Company 2": j2.company,
            location,
            salaryExpectation: salary,
            updatedStatus,
            profileURL,
        });
    }

    return { rows, stats };
}

/**
 * Runs in the SEEK tab. Returns true if a next-page control was found and clicked.
 */
function clickSeekTalentNextPage() {
    function visible(el) {
        if (!el) return false;
        const s = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
    }

    function tryClick(el) {
        if (!el || !visible(el)) return false;
        if (el.getAttribute("aria-disabled") === "true") return false;
        if (el.disabled) return false;
        el.click();
        return true;
    }

    const rel = document.querySelector('a[rel="next"]');
    if (rel && tryClick(rel)) return true;

    for (const el of document.querySelectorAll('[aria-label*="Next page" i], [aria-label*="Next Page" i]')) {
        if (tryClick(el)) return true;
    }
    for (const el of document.querySelectorAll('button[aria-label*="Next" i], a[aria-label*="Next" i]')) {
        if (tryClick(el)) return true;
    }

    for (const el of document.querySelectorAll(
        '[data-testid*="next" i], [data-automation*="next" i], button[name="next"], a[name="next"]',
    )) {
        if (tryClick(el)) return true;
    }

    const pagRoots = document.querySelectorAll(
        'nav[aria-label*="pagination" i], nav[aria-label*="Pagination" i], [data-testid*="pagination" i]',
    );
    for (const root of pagRoots) {
        for (const el of root.querySelectorAll("a[href], button")) {
            const t = (el.textContent || "").replace(/\s+/g, " ").trim();
            if (/^next(\s+page)?$/i.test(t) && tryClick(el)) return true;
        }
    }

    for (const el of document.querySelectorAll("button, a[href], [role='button']")) {
        const t = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (!/^next(\s+page)?$/i.test(t)) continue;
        if (
            el.closest("nav") ||
            el.closest('[class*="pagination" i]') ||
            el.closest('[data-testid*="pagination" i]')
        ) {
            if (tryClick(el)) return true;
        }
    }

    return false;
}

const MAX_TALENT_POOL_PAGES = 500;
const TALENT_POOL_PAGE_DELAY_MS = 2000;

function scrapeTalentPoolOnce(tabId) {
    return new Promise((resolve, reject) => {
        chrome.scripting.executeScript(
            {
                target: { tabId },
                func: extractSeekTalentPoolFromDom,
            },
            (results) => {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                }
                const res = results && results[0] && results[0].result;
                if (!res || !Array.isArray(res.rows)) {
                    reject(new Error("No data returned from page."));
                    return;
                }
                resolve(res);
            },
        );
    });
}

function clickNextOnTab(tabId) {
    return new Promise((resolve, reject) => {
        chrome.scripting.executeScript(
            {
                target: { tabId },
                func: clickSeekTalentNextPage,
            },
            (results) => {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                }
                const clicked = results && results[0] && results[0].result === true;
                resolve(clicked);
            },
        );
    });
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

/**
 * Scrapes the active SEEK list until there is no next page or safety limits hit.
 * @param {number} tabId
 * @param {(text: string) => void} [onProgress]
 */
async function extractTalentPoolAcrossPages(tabId, onProgress) {
    const allRows = [];
    let pagesVisited = 0;
    let emptyPageStreak = 0;

    while (pagesVisited < MAX_TALENT_POOL_PAGES) {
        if (onProgress) onProgress(`Extracting page ${pagesVisited + 1}…`);
        const res = await scrapeTalentPoolOnce(tabId);

        allRows.push(...res.rows);
        pagesVisited += 1;

        if (res.rows.length === 0) {
            emptyPageStreak += 1;
            if (emptyPageStreak >= 2) break;
        } else {
            emptyPageStreak = 0;
        }

        const clicked = await clickNextOnTab(tabId);
        if (!clicked) break;

        await sleep(TALENT_POOL_PAGE_DELAY_MS);
    }

    return { rows: allRows, pagesVisited };
}

function isSeekTalentResultsUrl(url) {
    if (!url || typeof url !== "string") return false;
    if (!url.includes("au.employer.seek.com")) return false;
    return url.includes("/talentsearch/search") || url.includes("/talentsearch/pooling/pool");
}

document.addEventListener("DOMContentLoaded", () => {
    const backButton = document.querySelector(".back-button");
    const extractExportButton = document.getElementById("extractExportButton");
    const extractionStatus = document.getElementById("extractionStatus");

    if (backButton) {
        backButton.addEventListener("click", () => {
            window.location.href = '../index.html';
        });
    }

    function setStatus(text) {
        if (extractionStatus) extractionStatus.textContent = text;
    }

    if (extractExportButton) {
        extractExportButton.addEventListener("click", () => {
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                const tab = tabs[0];
                if (!tab || tab.id == null) {
                    setStatus("Could not find active tab.");
                    return;
                }

                if (!isSeekTalentResultsUrl(tab.url || "")) {
                    setStatus("Open a SEEK Talent Pool in this window first.");
                    return;
                }

                setStatus("Extracting…");
                extractExportButton.disabled = true;

                extractTalentPoolAcrossPages(tab.id, setStatus)
                    .then(({ rows, pagesVisited }) => {
                        extractExportButton.disabled = false;

                        if (rows.length === 0) {
                            setStatus("No candidates found (checked " + pagesVisited + " page(s)).");
                            return;
                        }

                        const csv = rowsObjectsToCsv(rows, TALENT_POOL_CSV_HEADERS);
                        downloadCsvText(csv, "seek-talent-pool");
                        setStatus(`Exported ${rows.length} candidate(s) from ${pagesVisited} page(s) to CSV.`);
                    })
                    .catch((err) => {
                        extractExportButton.disabled = false;
                        setStatus(err.message || "Extraction failed.");
                    });
            });
        });
    }
});
