// Texts around a website: people, programs, money, connections and the operator.
import { refreshMessages } from './refresh-messages.ts'
import { signupMessages } from './signup-messages.ts'
import { firstSetupMessages } from './first-setup-messages.ts'
import { automationMessages } from './automation-messages.ts'
import { operatorMessages } from './operator-messages.ts'
import { guideMessages } from './guide-messages.ts'
import { operatorGuideMessages } from './operator-guide-messages.ts'
import { providerGuideMessages } from './provider-guide-messages.ts'
import { providerMessages } from './provider-messages.ts'
import { providerLinkMessages } from './provider-link-messages.ts'
import { dataSourceMessages } from './data-sources-messages.ts'
import { keywordDataMessages } from './keyword-data-messages.ts'
import { organizationMessages } from './organization-messages.ts'
import { activityMessages } from './activity-messages.ts'
import { siteSettingsMessages } from './site-settings-messages.ts'
import { siteGeneralMessages } from './site-general-messages.ts'
import { moduleMessages } from './module-messages.ts'
import { connectionMessages } from './connection-messages.ts'
import { siteHandoverMessages } from './site-handover-messages.ts'
import { teamMessages } from './team-messages.ts'
import { customerMessages } from './customers-messages.ts'
import { customerInvoiceMessages } from './customer-invoice-messages.ts'
import { fundsMessages } from './funds-messages.ts'
import { paymentMessages } from './payment-messages.ts'
import { billingReportMessages } from './billing-report-messages.ts'
import { budgetMessages } from './budget-messages.ts'
import { accountMessages } from './account-messages.ts'
import { agentComputerMessages } from './agent-computer-messages.ts'
import { programMessages } from './program-messages.ts'
import { repositoryMessages } from './repository-messages.ts'
import { companyProfileMessages } from './company-profile-messages.ts'
import { sourceMessages } from './source-messages.ts'
import { helpMessages } from './help-messages.ts'
import { workspaceMessages } from './workspace-messages.ts'
import { orderMessages } from './order-messages.ts'
import { purchasePreviewMessages } from './purchase-preview-messages.ts'
import { connectMessages } from './connect-messages.ts'
import { attentionMessages } from './order-attention-messages.ts'
import { addressMessages } from './address-messages.ts'
import { closureMessages } from './closure-messages.ts'
import { trashMessages } from './trash-messages.ts'

export const organizationCatalog = {
  ...refreshMessages,
  ...signupMessages,
  ...firstSetupMessages,
  ...automationMessages,
  ...operatorMessages,
  ...guideMessages,
  ...operatorGuideMessages,
  ...providerGuideMessages,
  ...providerMessages,
  ...providerLinkMessages,
  ...dataSourceMessages,
  ...keywordDataMessages,
  ...organizationMessages,
  ...activityMessages,
  ...siteSettingsMessages,
  ...siteGeneralMessages,
  ...siteHandoverMessages,
  ...moduleMessages,
  ...connectionMessages,
  ...teamMessages,
  ...customerMessages,
  ...customerInvoiceMessages,
  ...fundsMessages,
  ...paymentMessages,
  ...billingReportMessages,
  ...budgetMessages,
  ...accountMessages,
  ...agentComputerMessages,
  ...programMessages,
  ...repositoryMessages,
  ...companyProfileMessages,
  ...sourceMessages,
  ...helpMessages,
  ...workspaceMessages,
  ...orderMessages,
  ...purchasePreviewMessages,
  ...connectMessages,
  ...attentionMessages,
  ...addressMessages,
  ...closureMessages,
  ...trashMessages,
} as const
