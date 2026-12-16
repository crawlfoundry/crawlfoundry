import { z } from 'zod'

// The application forbids dynamic code, including capability probes at startup.
z.config({ jitless: true })
