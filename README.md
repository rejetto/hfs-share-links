# Share-links for HFS

HFS plugin to create links to download a file without login

Sign in to create and manage your share-links. Recipients can use them without signing in.

Access the menu of any file, and then click "share-link". You'll see something like this:

<img width="254" alt="image" src="https://github.com/user-attachments/assets/78cdfad2-3d4b-42f7-aa4b-37db4bf3c244" />

With **Time starts from first access**, a new link starts its timer when a download finishes, including a resumed download that reaches the last byte. An interrupted download leaves the timer pending, so the link can still be used. Uncheck **Start timer when the download finishes** to start the timer as soon as HFS accepts a download. Existing links keep their original start-on-accept behavior.

For folder links, a successful listing or deletion, or an accepted upload, also starts the timer. Downloads inside a folder and ZIP downloads use the same checkbox. A folder needs a positive duration when its timer starts on first access. For a file, zero closes the link to new requests at the selected trigger; downloads already accepted can finish.

If an expired link is waiting to delete a file, renaming the creator updates that pending deletion. On HFS 3.5 or later, **Remove references** in the account deletion dialog cancels it. Stopping or reloading the plugin also cancels pending file deletions.

---

On the Admin-panel you will see

<img width="610" alt="image" src="https://github.com/user-attachments/assets/1a49e538-078c-406c-a38e-6df391c42813" />

HFS ~ HTTP File Server https://github.com/rejetto/hfs
