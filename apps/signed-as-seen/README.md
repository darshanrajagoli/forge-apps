# Signed As Seen

Your approval only counts for what you saw. If the amount or the vendor's bank account changes, the approval is voided and comes back to you, and "Mark paid" is refused until it does.

**Demo video (2:23):** https://youtu.be/1Xk9E_RcfAk

You approve a $4,800 laptop order from a vendor you have used for years. Before it is paid, someone changes the amount to $48,000, or changes the vendor's bank account to a stranger's. Jira still shows your name next to "Approved".

The FBI's 2025 Internet Crime Report lists $3,046,598,558 in reported losses from business email compromise, a scam aimed at companies that pay suppliers (page 26; the exact quote is in docs/CLAIMS.md).

Doesn't Jira already lock approved requests? It does, but only after you approve. It cannot stop an edit made while you are reading, and it cannot see the vendor's bank account in Assets, Jira's asset list. Payments teams confirm bank changes by calling the vendor. Signed As Seen makes that call a step the new approval waits for. Signed As Seen protects the other signature, the manager's: their yes never outlives a change they didn't see.

![The approval packet for request FIN-1 refuses the approval: a red "Changed while you were reading" panel shows the amount went from $4,800 to $48,000 and says nothing was recorded.](docs/img/hero.png)

## Try it
Needs Jira Service Management and a site admin account. Assets is optional: if your site allows the Assets API the vendors live in Assets. If not (for example on a Free plan) the demo keeps them in a Vendor list on the same page.
1. Jira settings > Apps > Signed As Seen > **Set up demo site**. When it finishes, click **Open request #1**. It opens a full page with request #1 laid out for approval.
2. In a second tab edit **SAA Amount (USD)** to 48000. In the first tab type a reason and click Approve. The click is refused and the page shows "Amount (USD): $4,800 → $48,000". Set the amount back to 4800, click **Re-read the request**, and approve. The page reads "Approved. Ready to pay."
3. Keep that tab visible. With Assets: in Assets, Signed As Seen Vendors, change Northwind Traders' bank account. Without Assets: use the Vendor list under the request on the same page. Within about 10 seconds the page turns red, "Approval voided", and a new approval waits for you.
4. Decline it. The page reads "Declined. The money never moved." **Reset demo data** on the admin page starts over.

## Ask it from any MCP client
Signed As Seen exposes three read-only tools over MCP: approval-state (is the approval still valid, who gave it, what changed), approval-log (the receipt rows for one request, ready to export) and voided-list (recent voided approvals).
Connect Claude or Cursor to the app's MCP endpoint and ask "is the approval on FIN-1 still valid?". The tools only read, take your Jira permissions, and show bank accounts as the last 4 digits.
To check an exported receipt file offline, run `node scripts/verify-receipt.mjs receipts.json`.

## Technical implementation
- The approver sees a sealed copy of the request and the vendor's record. The click is checked against the live request, then Jira's own approval is made as the signed-in user. The app cannot approve for anyone.
- After approval the app re-checks on every edit to the request, every 5 seconds while the page is visible, and every 5 minutes for vendor changes it was not told about. Any change voids the approval and creates a new one.
- Bank accounts are stored only as a keyed hash plus the last 4 digits, on both the Assets path and the Vendor list path.
- Data is in Forge storage. No external services, no AI.
- Measured on six ways a request can change after you looked: Jira's lock stops three of them. Of the three it misses, Signed As Seen catches two in the browser and the third provisionally. See docs/LOCK_MATRIX.md and docs/CLAIMS.md.
- "Mark paid" is refused if the approval no longer matches what the approver saw (a workflow validator the demo setup attaches itself). After a change, the person who made it cannot give the new approval in the packet, and after a bank account change Approve stays off until a colleague records a callback to the vendor on a number already on file. The person who changed the account cannot record it, the person who records it cannot approve, and any edit after it cancels it.
- Four different people. Whoever raised the request cannot approve it (also not with Jira's own Approve button: that approval is voided). If the vendor's bank account changed in the last 30 days, even on a first approval, nobody can approve until a second person phones the vendor and records it. The person who raised the request, the person who changed the account, the person who calls and the approver must all be different, and the packet shows the four as a checklist. The number called must have been on file for 14 days: if the phone number changed in the last 14 days, the callback is refused. Limits: the 30 and 14 day checks use the vendor's Assets history, or the app's own vendor list; a bank account or phone number changed anywhere else cannot be seen, and the app cannot know whether the call happened. If the history cannot be read, approval is refused until it can.
- Check the payment file before it goes to the bank: on the admin page, paste the file (request key, amount, account number per line). A line is marked Pay only if the request is approved, the approval still matches what the approver saw, and the file pays exactly the approved amount to the account the approver saw. Anything else is marked Hold with the reason, for example "The file pays account ••9902. The approver saw ••4417." Nothing is stored and account numbers are only compared as a keyed hash.
- Your own project: the admin page has **Use an existing project**. Pick a service project and its amount, vendor, cost centre and approver fields, then add vendors to the app's own list (bank accounts stored as a hash plus the last 4 digits). The workflow needs the two statuses and the Void approval step named on that page, and the paid gate validator on your pay step. Nothing in the project is changed or deleted.
- Not built yet: attachments.
