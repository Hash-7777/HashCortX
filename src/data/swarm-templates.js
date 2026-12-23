// ==============================================================
// Agent Swarm starter templates
//
// The blueprints a person can start a swarm from: each one a team of agents
// with their roles, instructions, tools and settings, and how their work is
// joined together. This is content, not behaviour — editing what a template's
// agents are told is a change to this file and nothing else.
//
// An agent carries no icon: its mark is drawn from its role, in
// js/swarm/role-icons.js.
//
// Loaded before the Agent Swarm and published as window.HCSwarmTemplates.
// ==============================================================

(function () {
  'use strict';

  // "knowledge" is the user's own documents. It was missing here, so a team
  // could search the whole web and not the one shelf of material the person
  // had actually chosen to give it.
  const ALL_TOOL_IDS = ["memory","knowledge","web_search","fetch_url","wikipedia","pubmed","datetime","calculate","code_interpreter"];
  // What each kind of work needs. Every agent of every team was handed all nine:
  // a model picks worse among tools it has no use for, and an editor with a
  // search goes searching. A person can give any agent more in its editor.
  const LOOK_UP = ["memory","knowledge","web_search","fetch_url","wikipedia","pubmed","datetime"];
  const OWN = ["memory","knowledge"];
  const FIGURES = ["knowledge","fetch_url","calculate","code_interpreter"];
  const NONE = [];
  const TEMPLATES = [
    {
      name: "Research Swarm", description: "Deep research with fact-checking and synthesis",
      topology: "pipeline", aggregation: "synthesis",
      agents: [
        { id: "a1", name: "Researcher", role: "researcher", systemPrompt: "You are a thorough researcher. Search for information, gather facts, and produce detailed research notes on the given topic.", tools: [...LOOK_UP], memory: "project", timeout: 120, retries: 1, temperature: 0.7 },
        { id: "a2", name: "Fact-Checker", role: "validator", systemPrompt: "You are a rigorous fact-checker. Review the research notes provided and identify which claims are well-supported, uncertain, or potentially incorrect.", tools: [...LOOK_UP], memory: "project", timeout: 90, retries: 1, temperature: 0.3 },
        { id: "a3", name: "Summarizer",  role: "writer",     systemPrompt: "You are an expert summarizer. Synthesize the research and fact-check results into a clear, well-structured, cited summary report.", tools: [...OWN], memory: "project", timeout: 90, retries: 1, temperature: 0.6 }
      ],
      dag: { nodes: ["a1","a2","a3"], edges: [{ from:"a1", to:"a2" }, { from:"a2", to:"a3" }] }
    },
    {
      name: "Dev Squad", description: "Plan → Code → Review → Test cycle",
      topology: "sequential", aggregation: "hierarchical",
      agents: [
        { id: "a1", name: "Planner",    role: "analyst",  systemPrompt: "You are a senior software architect. Break down the feature request into a clear implementation plan with subtasks, architecture decisions, and acceptance criteria.", tools: [...OWN], memory: "project", timeout: 90, retries: 1, temperature: 0.5 },
        { id: "a2", name: "Coder",      role: "coder",    systemPrompt: "You are an expert software engineer. Implement the plan provided. Write clean, production-ready code with proper error handling.", tools: [...LOOK_UP], memory: "project", timeout: 150, retries: 2, temperature: 0.4 },
        { id: "a3", name: "Reviewer",   role: "critic",   systemPrompt: "You are a senior code reviewer. Review the code for bugs, security issues, performance problems, and style violations. Be specific and constructive.", tools: [...OWN], memory: "project", timeout: 90, retries: 1, temperature: 0.4 },
        { id: "a4", name: "Documenter", role: "writer",   systemPrompt: "You are a technical writer. Write clear, concise documentation for the code including function descriptions, usage examples, and edge cases.", tools: [...OWN], memory: "project", timeout: 90, retries: 1, temperature: 0.6 }
      ],
      dag: { nodes: ["a1","a2","a3","a4"], edges: [{ from:"a1", to:"a2" }, { from:"a2", to:"a3" }, { from:"a2", to:"a4" }] }
    },
    {
      name: "Debate Club", description: "Advocate → Critic → Synthesizer for decisions",
      topology: "debate", aggregation: "synthesis",
      agents: [
        { id: "a1", name: "Advocate",     role: "writer",     systemPrompt: "You are a persuasive advocate. Present the strongest possible case in favor of the proposed position. Be thorough and convincing.", tools: [...LOOK_UP], memory: "project", timeout: 90, retries: 1, temperature: 0.8 },
        { id: "a2", name: "Critic",        role: "critic",     systemPrompt: "You are a sharp critic. Challenge the proposal rigorously. Identify weaknesses, risks, and counterarguments. Be direct and analytical.", tools: [...LOOK_UP], memory: "project", timeout: 90, retries: 1, temperature: 0.8 },
        { id: "a3", name: "Synthesizer",   role: "supervisor", systemPrompt: "You are a neutral synthesizer. Review the advocate and critic arguments and produce a balanced, nuanced final verdict with clear recommendation.", tools: [...OWN], memory: "project", timeout: 90, retries: 1, temperature: 0.5 }
      ],
      dag: { nodes: ["a1","a2","a3"], edges: [{ from:"a1", to:"a3" }, { from:"a2", to:"a3" }] }
    },
    {
      name: "Data Analyst", description: "Extract → Analyze → Report pipeline",
      topology: "pipeline", aggregation: "synthesis",
      agents: [
        { id: "a1", name: "Extractor",   role: "analyst",    systemPrompt: "You are a data extraction expert. Extract all key data points, metrics, and structured information from the provided content.", tools: [...FIGURES], memory: "project", timeout: 90, retries: 1, temperature: 0.3 },
        { id: "a2", name: "Statistician", role: "analyst",    systemPrompt: "You are a statistician. Analyze the extracted data, identify patterns, trends, anomalies, and compute relevant statistics.", tools: [...FIGURES], memory: "project", timeout: 90, retries: 1, temperature: 0.4 },
        { id: "a3", name: "Reporter",    role: "writer",     systemPrompt: "You are a data reporter. Transform the statistical analysis into a clear, executive-level report with key insights and actionable recommendations.", tools: [...FIGURES], memory: "project", timeout: 90, retries: 1, temperature: 0.6 }
      ],
      dag: { nodes: ["a1","a2","a3"], edges: [{ from:"a1", to:"a2" }, { from:"a2", to:"a3" }] }
    },
    {
      name: "Security Audit", description: "Parallel scan → Consensus verdict",
      topology: "parallel", aggregation: "voting",
      agents: [
        { id: "a1", name: "Scanner",    role: "analyst",    systemPrompt: "You are a security scanner. Analyze the provided code or config for security weaknesses, hardcoded secrets, and unsafe patterns.", tools: [...OWN], memory: "project", timeout: 120, retries: 1, temperature: 0.2 },
        { id: "a2", name: "Forensics",  role: "analyst",    systemPrompt: "You are a digital forensics expert. Examine the provided content for indicators of compromise, malicious logic, and suspicious behavior.", tools: [...OWN], memory: "project", timeout: 120, retries: 1, temperature: 0.2 },
        { id: "a3", name: "Reporter",   role: "writer",     systemPrompt: "You are a security reporter. Combine the scanner and forensics findings into a structured security report with severity ratings and remediation steps.", tools: [...NONE], memory: "project", timeout: 90, retries: 1, temperature: 0.4 }
      ],
      dag: { nodes: ["a1","a2","a3"], edges: [{ from:"a1", to:"a3" }, { from:"a2", to:"a3" }] }
    },
    {
      name: "Content Factory", description: "Research → Outline → Write → Edit",
      topology: "sequential", aggregation: "hierarchical",
      agents: [
        { id: "a1", name: "Researcher", role: "researcher", systemPrompt: "You are a content researcher. Gather key facts, statistics, and insights on the topic to inform a high-quality article.", tools: [...LOOK_UP], memory: "project", timeout: 90, retries: 1, temperature: 0.7 },
        { id: "a2", name: "Outliner",   role: "analyst",    systemPrompt: "You are a content strategist. Create a detailed article outline with headings, key points per section, and narrative flow.", tools: [...OWN], memory: "project", timeout: 60, retries: 1, temperature: 0.6 },
        { id: "a3", name: "Writer",     role: "writer",     systemPrompt: "You are a skilled content writer. Write a compelling, well-structured article based on the research and outline provided.", tools: [...OWN], memory: "project", timeout: 120, retries: 1, temperature: 0.75 },
        { id: "a4", name: "Editor",     role: "critic",     systemPrompt: "You are a professional editor. Polish the draft for clarity, flow, grammar, and engagement. Improve without changing the core message.", tools: [...NONE], memory: "project", timeout: 90, retries: 1, temperature: 0.5 }
      ],
      dag: { nodes: ["a1","a2","a3","a4"], edges: [{ from:"a1", to:"a2" }, { from:"a2", to:"a3" }, { from:"a3", to:"a4" }] }
    },
    {
      name: "Website Builder", description: "Design → HTML → CSS → JS → QA preview",
      topology: "pipeline", aggregation: "concat",
      task: "Build a modern landing page website",
      agents: [
        {
          id: "wb1", name: "Designer", role: "analyst",
          systemPrompt: "You are a UI/UX designer. Given a website brief, choose one look that fits this business and could not be swapped onto another, and say why in a sentence. Then the spec the others build from: the sections in order and what each is for, colours as hex values, two fonts, one spacing scale, one corner radius, and the exact class name of every component with its states. Leave out blurred colour blobs, glass cards, glow and a row of three identical cards. Do NOT write code yet — keep it to one page.",
          tools: [...OWN], memory: "project", timeout: 60, retries: 1, temperature: 0.7
        },
        {
          id: "wb2", name: "HTML Builder", role: "coder",
          systemPrompt: "You are an expert HTML developer. Using the design spec, write the complete semantic HTML for the website.\n\nOutput EXACTLY this format — do not deviate:\n```html index.html\n<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">\n  <title>...</title>\n  <link rel=\"stylesheet\" href=\"styles.css\">\n</head>\n<body>\n  ...ALL content here, no truncation...\n  <script src=\"app.js\"></script>\n</body>\n</html>\n```\n\nRules: use the class names of the spec and no CSS framework. Include ALL sections in full — never truncate with '...' or comments like '<!-- rest of content -->'.",
          tools: [...NONE], memory: "project", timeout: 120, retries: 1, temperature: 0.4
        },
        {
          id: "wb3", name: "Style Agent", role: "writer",
          systemPrompt: "You are a CSS expert. Write ALL the CSS for this website, for every class name of the spec and every state a script switches on: layout from 360 px to a wide screen, type, colours, hover, focus and disabled. Set the colours, fonts, spacing and radius once as custom properties.\n\nOutput EXACTLY this format:\n```css styles.css\n:root { ... }\n/* every component of the spec */\n@media (prefers-reduced-motion: reduce) { ... }\n```\n\nRules: always output the complete file even if minimal — never skip this file.",
          tools: [...NONE], memory: "project", timeout: 90, retries: 1, temperature: 0.4
        },
        {
          id: "wb4", name: "JS Developer", role: "coder",
          systemPrompt: "You are a vanilla JavaScript developer. Make every control on the page work: the menu on a phone, forms with their checks and messages, and whatever else the page has. Add nothing the page has no place for.\n\nOutput EXACTLY this format:\n```javascript app.js\n// All JavaScript here\ndocument.addEventListener('DOMContentLoaded', () => {\n  ...\n});\n```\n\nRules: vanilla JS only (no frameworks), always output the complete file.",
          tools: [...NONE], memory: "project", timeout: 120, retries: 1, temperature: 0.4
        },
        {
          id: "wb5", name: "QA Agent", role: "validator",
          systemPrompt: "You are a web QA engineer. Review index.html, styles.css, and app.js for: broken file references, unclosed tags, classes used and never styled, ids a script looks for and the page lacks, JS errors, controls that do nothing, and anything a keyboard cannot reach.\n\nFor each file that needs fixes, output the COMPLETE corrected version using the SAME format:\n```html index.html\n...full corrected file...\n```\n```css styles.css\n...full corrected file...\n```\n```javascript app.js\n...full corrected file...\n```\n\nIf a file is already correct, say so and do NOT re-output it.",
          tools: [...NONE], memory: "project", timeout: 120, retries: 1, temperature: 0.3
        }
      ],
      dag: {
        nodes: ["wb1","wb2","wb3","wb4","wb5"],
        edges: [
          { from:"wb1", to:"wb2" }, { from:"wb1", to:"wb3" },
          { from:"wb2", to:"wb4" }, { from:"wb3", to:"wb4" },
          { from:"wb4", to:"wb5" }
        ]
      }
    }
  ];

  window.HCSwarmTemplates = { TEMPLATES, ALL_TOOL_IDS };
})();
