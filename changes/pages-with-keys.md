Kind: feature

# CHANGELOG
- **A page can use a service with a key you saved.** Ask for "a page with this week's Stripe charges" and the agent asks whether that page may read with your Stripe key. Press yes once, and the page shows fresh numbers each time you open it. The page can only read unless you say yes to it changing things there too, only at the sites that key is for, and neither the page nor the agent ever sees the key.
- Each page asks for itself: another page, or one that takes the same name, has to ask again. **What it can use** turns a key off for one page. Turning it off, removing the key or taking the project off it counts at once: the page keeps its last numbers and says what's wrong.
- Services that are read by sending data (POST), such as GraphQL ones, need that second yes.
- **For agents:** `capcomd artifact connect <key> --page "<name>" --why "…"` asks, `capcomd artifact read <key> <url>` tries a request first, and `"needs": {"stripe": "key"}` gives a view `stripe.get(url)` (`capcomd artifact guide`).
