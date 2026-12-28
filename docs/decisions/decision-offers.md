# Offering to save a message as a decision (step 3.4)

**Problem.** Decisions are only recorded when an owner or admin remembers to mark the message.

**Choice.** The server looks at each new message with fixed wording rules. A message that sounds like a decision is offered to the owners and admins of the group: "Save this as a decision?".

**Why no AI call.** The plan said: rules first, the model if needed. We use the rules only.
- It costs nothing and uses none of the AI requests.
- No chat text is sent out for it.
- It works when the company has turned AI off.
- The same message always gives the same result, so it can be tested.

**How it works.**
- Only a text message from someone who is an owner or admin at that moment, by the role in the database. A member cannot make the app offer anything. Old messages are not checked.
- The message is read sentence by sentence. One sentence must have clear wording ("we decided", "decision:", "let's go with", "we will use", "approved", "final:") and nothing that makes it a question, an idea, a condition or a refusal.
- Quoted lines, words in quotation marks and lines copied from a chat ("Asha (owner): ...") are left out first.
- The check runs before the message is stored, so the offer is stored with it in one write. 10,000 characters took at most 4 ms. An error in the check is logged and the message is sent.
- The message keeps only the mark that it is offered. The mark is removed when somebody dismisses it or saves the decision. An offer never creates a decision.
- Only owners and admins get the mark, in the message list and live. Live it goes to each of them by name, because members are in the group's room too.

**Measured** on a fixed list of 61 messages, written before the rules (`Server/tests/helpers/decisionMessages.js`):

| | Messages | Offered |
|---|---|---|
| Decisions | 27 | 23 found, 4 missed |
| Not decisions | 34 | 0 wrongly offered |

The four misses:
- "No more discussion please, we're using Figma for all designs."
- "From today all invoices must be checked by two people."
- "Ravi asked "should we wait?" - no, we decided to ship on Friday."
- "We won't support Internet Explorer any more."

The list is small and made up, and one person wrote both the list and the rules. Real chats will give worse numbers.

**Trade-offs.**
- When in doubt nothing is offered. A missed decision can still be marked by hand, but wrong offers teach people to ignore them.
- "Logo: we decided on blue" is missed, because "Logo:" looks like the name of a person.
- "We will use what we have for lunch" is offered. The rules know words, not meaning.
- English only.
- Someone who becomes an admin sees open offers after the page is loaded again.

**Revisit when** groups write in other languages, or people say that offers are often wrong or missing.
