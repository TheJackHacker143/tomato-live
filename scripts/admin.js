import { issue } from '../server/auth.js'
if (!(process.env.JWT_SECRET?.length >= 32)) throw Error('Missing signing key')
console.log(await issue(process.env.JWT_SECRET, 'ops', 'admin'))
