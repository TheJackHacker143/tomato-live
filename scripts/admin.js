import { issueToken } from '../server/auth.js'
if (!process.env.JWT_SECRET) throw Error('Run npm run setup first')
console.log(issueToken('ops', 'admin'))
