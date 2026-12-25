// The most guessed passwords of 8 characters or more. Compared without regard to case.
export const COMMON_PASSWORDS = new Set(`
password password1 password12 password123 password1234 passw0rd p@ssword p@ssw0rd p@ssw0rd1 password@123 password!
12345678 123456789 1234567890 87654321 11111111 00000000 88888888 12341234 123123123 11223344 147258369 987654321
qwertyui qwertyuiop qwerty12 qwerty123 qwerty1234 1q2w3e4r 1q2w3e4r5t q1w2e3r4 1qaz2wsx zaq12wsx asdfghjk asdfghjkl
abc12345 abcd1234 abc123456 a1b2c3d4 aa123456 iloveyou iloveyou1 sunshine sunshine1 princess princess1 football football1
baseball basketball superman starwars whatever computer internet jennifer michelle trustno1 letmein1 letmein123
welcome1 welcome123 welcome@123 admin123 admin1234 admin@123 administrator changeme changeme123 monkey123 dragon123
master123 secret123 default123 company123 collix123 test1234 temp1234 india@123
`.trim().split(/\s+/));
