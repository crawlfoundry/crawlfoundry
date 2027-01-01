# Claude on your computer

The starter uses your Claude subscription for your own website chat, company descriptions and suggested replies to reviews. It works in the Cloud and on self-hosted installations. Your organization must allow the feature for the website. Chat also needs the chat service to be running.

## Connect

1. Install Node.js 24.15 or a later 24.x release and Claude Code on Windows, macOS or Linux. Use the official Claude Code installation in its standard location. The starter checks for version 2.1.354 or later in the 2.x series. Sign in to your subscription directly in Claude Code.
2. Choose **Connect an AI** in the chat or under **My account**, then Claude. Copy your personal command. Check your installation’s address. Run the command only on your own computer. Keep the code private. It works once and expires in five minutes.
3. Check that the name and app address shown match your account. If either looks wrong, close the window immediately. Otherwise, keep it open.
4. **Reopen the starter.** Copy the command from Crawl Foundry and run it in a terminal. After an update to your installation, copy the new command from the app. You can disconnect your device in Crawl Foundry. Pair it again after 90 days.

**My account** and the line above your question show whether your computer is connected and ready. Changing or resetting your password or having your account blocked disconnects your device. Request a new command after signing back in. Ending just one other session keeps the device connected.

No Docker installation is needed. The starter checks your version and sign-in before every request. Claude Code keeps your sign-in. The starter stores only your installation address, a device key, its expiry and a fingerprint of your Claude account on your computer.

## When your computer is off

After 45 seconds without a signal, you cannot send a new question. Open the starter and check the connection again. Unsent questions will never run later. Text requests can wait for up to 24 hours. If the server restarts and loses a request, it records the interruption without sending the request again. Check recent failures before placing a new order. Pair again if you change your Claude account. Cancel a waiting text beside its button. Claude may already have used some of your allowance when you cancel.

Crawl Foundry charges no AI fees for these requests. Your subscription limits apply. If you run out of allowance or need to sign in again, Crawl Foundry never switches automatically to your balance or another account.

## What Claude can see

Claude receives your question or the material selected for the text. In chat it can read shared data for the current website, show views, ask questions and make suggestions. It cannot buy or change anything. Text requests have no website tools. Reviews can contain misleading instructions. Check suggestions before publishing.

The starter uses an empty directory and turns off personal extensions and file tools for each request. Claude Code runs with your computer account’s permissions. A flaw in the program could still affect other data on the computer. Scheduled agents continue to use the [separate package](external-agent.md).
