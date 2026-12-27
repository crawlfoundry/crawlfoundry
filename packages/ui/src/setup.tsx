// The guided first setup of an installation. It loads on its own, no other page needs it.
export {
  SetupAgain,
  SetupChoices,
  SetupField,
  SetupForm,
  SetupFrame,
  SetupHint,
  SetupModules,
  SetupServices,
  SetupSplit,
  type SetupChoice,
  type SetupModuleGroup,
  type SetupService,
} from './setup-frame.tsx'
export { SetupWay, type SetupPart } from './setup-way.tsx'
export {
  AccessPicture,
  AccountPicture,
  LegalPicture,
  ModePicture,
  ModulesPicture,
  OwnPicture,
  PaymentsPicture,
  ServicesPicture,
  SourcesPicture,
  TerminalPicture,
  WebsitePicture,
  type PictureApp,
  type PictureFeed,
  type PicturePanel,
  type PictureService,
} from './setup-pictures.tsx'
export type { PictureModule, PictureWord, PictureWords } from './setup-scenes.tsx'
export {
  ConnectCard,
  SetupLinks,
  SourceCard,
  type ConnectTile,
  type SetupLink,
  type SourceEntry,
} from './setup-sources.tsx'
