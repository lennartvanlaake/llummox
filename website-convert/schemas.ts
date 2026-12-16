
const ts = String.raw
export const scoutSchema = ts`
    type Element = {
      // short
      description: string,
      // any navigation links in this element
      links: string[]
    }
    type Layout = {
      // must be unique
      name: string,
      navigation: Element | null,
      footer: Element | null,
      otherElements: Element[],
      // name of layout it inherits from. If all pages share the same nav, but only some share the same footer, describe nav in "base" and use inheritsFrom: "base" for the pages with the same footer.
      inheritsFrom: string | null
    }
    type StructureProperty = {
	// Used to render editing-widget in CMS for this structure
	type: "boolean" | "datetime" | "file" | "image" | "list" | "number" | "select" | "string" | "object" 
	description: string
    }
    type Structure = {
	properties: StructureProperty[]
    }
    type Page = {
      title: string,
      // relative to base
      url: string,
      // keep it short
      description: string,
      // true if all non-layout elements can be described as md - simple page with content in central column. false if that is not the case: pages with repeating structures (grids of persons, lists of files, picture galaries etc)
      couldBeMarkdown: boolean,
      // refers to the Layout applicable to this page
      layoutName: string | null,
      // refers to the name of a Structure applicable to this page. If structure = person, and this is a 'team' page with person cards, this should be ["person"]. Should always be [] when couldBeMarkdown is true.
      structures: string[]
    }
    type Schema = {
	layouts: Layout[],
	structures: Structure[],
 	pages: Page[]
    }
  `

export const buildSchema = ts`
    type GeneratedFile = {
      // path relative to the target project
      path: string,
      // why this file exists or changed
      purpose: string
    }
    type Schema = {
      files: GeneratedFile[],
      pagesBuilt: number,
      notes: string
    }
  `

export const codeScout = ts`
    type File = {
      // path relative to the target project
      path: string,
      // what this file does
      purpose: string
    }
    type Observation = {
      // observation about structure, notes, remarks etc.
      content: string
    }
    type Schema = {
      files: File[],
      observations: Observation[],
      // steps in the plan
      plan: string[],
      conclusion: string
    }
  `

export const resultOnly = ts`
    type Schema = {
	result: string
    }
  `
