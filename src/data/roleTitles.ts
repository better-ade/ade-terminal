/**
 * The nineteen role ids the fleet view attributes lanes to, in display order
 * (delivery flow, then the company roles, then the advisory ones), with their
 * titles. The ids are the keys of ROLE_COLORS in agentColors.ts.
 */
const ROLES: [id: string, title: string][] = [
  ["analyst", "Analyst"],
  ["product-manager", "Product Manager"],
  ["designer", "Designer"],
  ["architect", "Architect"],
  ["product-owner", "Product Owner"],
  ["scrum-master", "Scrum Master"],
  ["developer", "Developer"],
  ["qa", "QA"],
  ["devops", "DevOps"],
  ["adversarial-reviewer", "Adversarial Reviewer"],
  ["security-engineer", "Security Engineer"],
  ["sre", "Site Reliability Engineer"],
  ["release-manager", "Release Manager"],
  ["engineering-manager", "Engineering Manager"],
  ["support-engineer", "Support Engineer"],
  ["solutions-engineer", "Solutions Engineer"],
  ["brainstorming-architect", "Brainstorming Architect"],
  ["technical-writer", "Technical Writer"],
  ["advisor", "Advisor"],
];

export const ROLE_ORDER: string[] = ROLES.map(([id]) => id);

const TITLES = new Map(ROLES);

/** A role's title, or undefined for an id that is not one of the nineteen. */
export function roleTitle(id: string): string | undefined {
  return TITLES.get(id);
}
