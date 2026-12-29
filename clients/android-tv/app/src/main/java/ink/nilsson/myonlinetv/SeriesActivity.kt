package ink.nilsson.myonlinetv

import android.content.Intent
import android.os.Bundle
import android.view.View
import androidx.core.widget.doAfterTextChanged
import androidx.appcompat.app.AppCompatActivity
import androidx.recyclerview.widget.LinearLayoutManager
import ink.nilsson.myonlinetv.databinding.ActivityBrowseBinding
import kotlin.concurrent.thread

class SeriesActivity:AppCompatActivity() {
    private var allRows:List<TvItem> = emptyList()
    private var loaded = false
    private lateinit var b:ActivityBrowseBinding
    private val api=MyOnlineApi()
    private val adapter=TvItemAdapter { play(it) }
    private lateinit var server:String
    private lateinit var providerId:String

    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        b=ActivityBrowseBinding.inflate(layoutInflater)
        setContentView(b.root)
        server=intent.getStringExtra("server") ?: return finish()
        providerId=intent.getStringExtra("providerId") ?: return finish()
        val seriesId=intent.getStringExtra("seriesId") ?: return finish()
        b.title.text=intent.getStringExtra("title") ?: "Series"
        b.list.layoutManager=LinearLayoutManager(this)
        b.list.adapter=adapter
        b.searchInput.doAfterTextChanged { if(loaded) filterRows() }
        b.searchInput.hint = "Search episodes"
        b.retryButton.setOnClickListener { load(seriesId) }
        load(seriesId)
    }

    private fun load(seriesId:String) {
        loaded = false
        b.retryButton.visibility = View.GONE
        b.searchInput.isEnabled = false
        b.status.text = "Loading episodes…"
        adapter.replace(emptyList())
        thread {
            try {
                val info=api.seriesInfo(server,providerId,seriesId)
                val eps=info.optJSONArray("episodes")
                val rows=buildList {
                    if(eps!=null) for(i in 0 until eps.length()) {
                        val e=eps.getJSONObject(i)
                        add(TvItem(
                            id=e.optString("id"),
                            title=e.optString("title","Episode ${e.optString("episode")}"),
                            subtitle="Season ${e.optString("season")} · Episode ${e.optString("episode")}",
                            extension=e.optString("extension","mp4"),
                            kind="episode"
                        ))
                    }
                }
                runOnUiThread {
                    allRows = rows
                    loaded = true
                    b.searchInput.isEnabled = true
                    filterRows()
                    if(rows.isNotEmpty()) b.list.requestFocus()
                }
            } catch(e:Exception) {
                runOnUiThread { b.status.text="Could not load episodes: ${e.message}"; b.retryButton.visibility = View.VISIBLE; b.retryButton.requestFocus() }
            }
        }
    }

    private fun filterRows() {
        val query = b.searchInput.text.toString().trim()
        val rows = allRows.filter { it.title.contains(query, ignoreCase = true) || it.subtitle.contains(query, ignoreCase = true) }
        adapter.replace(rows)
        b.status.text = when {
            allRows.isEmpty() -> "No items available"
            rows.isEmpty() -> "No matching items"
            else -> "${rows.size} of ${allRows.size} items"
        }
    }

    private fun play(item:TvItem) {
        b.status.text="Opening ${item.title}…"
        thread {
            try {
                val token=api.episodeToken(server,providerId,item.id,item.extension).optString("playToken")
                if(token.isBlank()) throw IllegalStateException("No playback token")
                runOnUiThread {
                    startActivity(Intent(this,PlayerActivity::class.java)
                        .putExtra("title",item.title)
                        .putExtra("server",server)
                        .putExtra("url",api.proxyUrl(server,token)))
                }
            } catch(e:Exception) { runOnUiThread{b.status.text="Playback error: ${e.message}"} }
        }
    }
}
