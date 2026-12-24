// One complete stderr line with empty stdout and exit 1. Keep the legacy
// fallback for mixed versions. No database or caller text crosses this boundary.
export const operatorRefusal = {
  pairing: 'Local operation refused. cf-operator/1 pairing\n',
  statement: 'Local operation refused. cf-operator/1 statement\n',
  recovery: 'Local operation refused. cf-operator/1 recovery\n',
  review: 'Local operation refused. cf-operator/1 review\n',
  unknown: 'Local operation refused. Check the command, account, database version and recovery state.\n',
} as const

export class OperatorRefusal extends Error {
  readonly reason: keyof typeof operatorRefusal
  constructor(reason: keyof typeof operatorRefusal, message: string) {
    super(message)
    this.reason = reason
  }
}
