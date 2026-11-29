import { skillKey } from "@/lib/demand-count";

// Finding skills in a job's text without a language model, so the whole pool
// can be read on every fetch. A skill is found when its name (or a spelling of
// it) stands as a word in the text. The vocabulary is a seed of common skills
// plus every skill name seen elsewhere (in scoring's breakdowns, in profiles),
// so it learns the skills the user's market actually asks for.

/** Common skills of tech, data, design, marketing and operations roles, each with the spellings it's written in. The first spelling names it. */
export const SEED_SKILLS: readonly (readonly string[])[] = [
  ["JavaScript", "js", "ecmascript"], ["TypeScript"], ["Python"], ["Java"], ["Kotlin"], ["Swift"], ["Golang", "go lang"], ["Rust"], ["PHP"], ["Ruby"], ["Scala"], ["C++"], ["C#", "c sharp"], ["Dart"],
  ["React", "react.js", "reactjs"], ["Next.js", "nextjs"], ["Vue", "vue.js", "vuejs"], ["Angular", "angularjs"], ["Svelte"], ["Node.js", "nodejs", "node js"], ["Express", "express.js"], ["NestJS"],
  ["Django"], ["Flask"], ["FastAPI"], ["Spring Boot", "spring"], ["Laravel"], ["Ruby on Rails", "rails"], [".NET", "dotnet", "asp.net"], ["Flutter"], ["React Native"],
  ["HTML"], ["CSS"], ["Sass", "scss"], ["Tailwind", "tailwind css", "tailwindcss"], ["Bootstrap"], ["GraphQL"], ["REST", "restful", "rest api", "rest apis"], ["gRPC"], ["WebSockets", "websocket"],
  ["SQL"], ["PostgreSQL", "postgres"], ["MySQL"], ["MongoDB"], ["Redis"], ["Elasticsearch"], ["SQLite"], ["DynamoDB"], ["Kafka"], ["RabbitMQ"], ["Snowflake"], ["BigQuery"], ["dbt"], ["Airflow"], ["Spark", "apache spark", "pyspark"], ["Hadoop"],
  ["AWS", "amazon web services"], ["Azure"], ["GCP", "google cloud"], ["Docker"], ["Kubernetes", "k8s"], ["Terraform"], ["Ansible"], ["Jenkins"], ["GitHub Actions"], ["GitLab CI"], ["CI/CD", "ci cd", "continuous integration"], ["Linux"], ["Git"], ["Nginx"], ["Serverless"], ["Microservices", "microservice"],
  ["Machine Learning", "ml"], ["Deep Learning"], ["NLP", "natural language processing"], ["Computer Vision"], ["TensorFlow"], ["PyTorch"], ["scikit-learn", "sklearn"], ["Pandas"], ["NumPy"], ["LLM", "llms", "large language models"], ["Generative AI", "genai"], ["Prompt Engineering"], ["RAG", "retrieval augmented generation"], ["Data Analysis", "data analytics"], ["Power BI", "powerbi"], ["Tableau"], ["Excel"], ["Looker"], ["Statistics"], ["A/B Testing", "ab testing"],
  ["Figma"], ["Sketch"], ["Adobe XD"], ["Photoshop"], ["Illustrator"], ["After Effects"], ["Premiere Pro"], ["UI/UX", "ui ux"], ["UX Research", "user research"], ["Wireframing"], ["Prototyping"], ["Design Systems", "design system"],
  ["SEO", "search engine optimization"], ["SEM", "google ads", "adwords"], ["Content Marketing"], ["Social Media Marketing", "social media"], ["Email Marketing"], ["Copywriting"], ["Google Analytics", "ga4"], ["HubSpot"], ["Salesforce"], ["Meta Ads", "facebook ads"], ["Shopify"], ["WordPress"], ["Webflow"],
  ["Agile"], ["Scrum"], ["Kanban"], ["Jira"], ["Product Management"], ["Project Management"], ["Stakeholder Management"], ["Leadership"], ["Communication"], ["Customer Support"], ["Sales"], ["Accounting"], ["QuickBooks"], ["Cybersecurity", "information security", "infosec"], ["Penetration Testing", "pentesting"], ["QA", "quality assurance"], ["Selenium"], ["Cypress"], ["Playwright"], ["Jest"], ["Unit Testing"], ["TDD", "test driven development"],
];

export type Vocabulary = { names: Map<string, string>; matcher: RegExp | null };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/** A spelling as it's compared: lower case, without accents and extra spaces. (Not skillKey, which drops dots: "node.js" must stay findable in text.) */
const spell = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * A matcher for `extra` names (skills seen elsewhere) and the seed's. Names of
 * one or two letters are never matched by themselves ("C", "R", "Go" would
 * be found in everything); their longer spellings are.
 */
export function buildVocabulary(extra: readonly string[] = []): Vocabulary {
  const names = new Map<string, string>(); // spelling key → the skill's name
  const add = (name: string, spellings: readonly string[]) => {
    for (const spelling of [name, ...spellings]) {
      const key = spell(spelling);
      if (key.replace(/[^a-z0-9]/g, "").length < 3 && !/[+#.]/.test(key)) continue;
      if (!names.has(key)) names.set(key, name);
    }
  };
  for (const [name, ...spellings] of SEED_SKILLS) add(name!, spellings);
  for (const name of extra) {
    const trimmed = name.trim();
    if (trimmed && trimmed.length <= 40 && trimmed.split(/\s+/).length <= 4) add(trimmed, []);
  }
  if (names.size === 0) return { names, matcher: null };
  // Longest first, so "react native" wins over "react".
  const alternatives = [...names.keys()].toSorted((a, b) => b.length - a.length).map(escape);
  const matcher = new RegExp(`(?<![\\p{L}\\p{N}+#.])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}]|\\+\\+|#)`, "giu");
  return { names, matcher };
}

/** The skills a text names: each once, as { key, name }, in order of appearance. */
export function skillsIn(text: string, vocabulary: Vocabulary): { key: string; name: string }[] {
  if (!vocabulary.matcher) return [];
  const found = new Map<string, string>();
  const normal = text.normalize("NFKD").replace(/\p{M}/gu, "").slice(0, 20_000);
  for (const match of normal.matchAll(vocabulary.matcher)) {
    const name = vocabulary.names.get(spell(match[0]));
    if (name) {
      const key = skillKey(name);
      if (!found.has(key)) found.set(key, name);
    }
  }
  return [...found].map(([key, name]) => ({ key, name }));
}
