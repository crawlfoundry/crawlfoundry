import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills'
import { guides } from '@crawlfoundry/knowledge'

// The guides travel with a connection, so that nobody has to install or update them. Programs that
// do not know the skills extension read them with seo_knowledge or load the plugin.
const files = Object.entries(guides).map(([name, text]) => [`${name}/SKILL.md`, text] as const)
export const guideSkills = await SkillsExtension.load(memorySkillFiles(Object.fromEntries(files)), {
  strict: true,
  cacheHint: { ttlMs: 3_600_000, cacheScope: 'public' },
})
