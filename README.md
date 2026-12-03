# Share-links for HFS

Share files and folders with HFS 3.4 or later.

Sign in to create and manage your share-links. Recipients can use them without signing in.

Open the menu of a file or folder and choose **Share-links**. Under **Time to live**, choose **no expiration** for a permanent link, or enter a duration.

<img width="254" alt="image" src="https://github.com/user-attachments/assets/78cdfad2-3d4b-42f7-aa4b-37db4bf3c244" />

With **Time starts from first access**, a new link starts its timer when a download finishes, including a resumed download that reaches the last byte. An interrupted download leaves the timer pending, so the link can still be used. Uncheck **Start timer when the download finishes** to start the timer as soon as HFS accepts a download. Existing links keep their original start-on-accept behavior.

A folder link starts its timer on a successful listing or deletion, or an accepted upload, when the link offers that operation, even if the visitor's own account already allowed it. For an upload-only link, browsing the folder with your own account leaves the timer pending. Downloads inside a folder and ZIP downloads use the same checkbox. A folder needs a positive duration when its timer starts on first access. For a file, zero closes the link to new requests at the selected trigger. Downloads already accepted can finish.

If an expired link is waiting to delete a file, renaming the creator updates that pending deletion. On HFS 3.5 or later, **Remove references** in the account deletion dialog cancels it. Stopping or reloading the plugin also cancels pending file deletions.

---

### Managing existing links

In HFS Admin, open **Plugins** and click **Options** on the **Share-links** row. The **Links** table includes links created before sign-in was required. A legacy folder link with a zero-duration first-access timer stays disabled until you set a positive duration or turn off that timer.

For links owned by an account, HFS checks the creator’s current permissions on the requested item. **Delete file on expiration** applies to the file currently at the shared path. If the creator can no longer delete it, or an old link has no identifiable creator, the file stays in place. New links created directly in this Admin table use the administrator’s configured grants.

While the plugin is active, renaming an account updates its links. On HFS 3.5 or later, removing account references when deleting an account also revokes its links. Choosing to keep the references lets those links work again if the username is recreated with the required permissions.

<img width="610" alt="image" src="https://github.com/user-attachments/assets/1a49e538-078c-406c-a38e-6df391c42813" />

HFS ~ HTTP File Server https://github.com/rejetto/hfs
